// =====================================================================
// wfs.js – Database access of the app via the GeoServer (WFS / WFS-T)
//
// Writes reports, tracks and users to the database with a WFS transaction
// (WFS-T) and loads reports and the user's own tracks with WFS GetFeature.
// The addresses and layer names are in config.js (WFS_CONFIG).
//
// Functions called by app.js:
//   dbInsertUser(user)      → table user
//   dbInsertReport(report)  → table unsafe_point
//   dbInsertTrack(track)    → table actual_track
//   dbLoadReports()         ← all reports (category and location only)
//   dbLoadTracks(userId)    ← the user's own past tracks
//   escapeXml(text)         Replace special characters (also used for HTML in app.js)
//
// Internal helper functions:
//   insertFeature           Placeholder mode or real insert
//   buildInsertXml          Build the XML for the WFS transaction
//   coordinatesGml, pointGml, multiLineGml   Geometries as GML
//   sendTransaction         Send the XML to the GeoServer, read the new ID
//   findXmlNode, parseFeatureId              Evaluate the response
//   storePending, getPendingData             Placeholder mode (localStorage)
//
// The insert functions return a Promise:
//   Success: { id, pending }  id = new ID from the database (or null)
//                             pending = true if only stored in the browser
//   Error:   Error with a message
//
// Placeholder mode (WFS_CONFIG.enabled = false, see config.js):
// Nothing is sent to the server. The data ends up in the browser (localStorage,
// key «safesteps_pending») and in the console. View it in the browser console with:
//   getPendingData()
// =====================================================================

const PENDING_KEY = "safesteps_pending";


// ------- Save data (insert) -------
//
// The fields are in the same order as the columns in the table
// (incl. geometry). user_id, track_id and unsafe_point_id are left out on purpose:
// the database assigns these IDs itself.
// Values that are null are left out → the database then stores NULL.

// Create a new user (details from the welcome screen)
function dbInsertUser(user) {
    return insertFeature(WFS_CONFIG.layers.user, {
        username: user.username,
        gender: user.gender,
        age: user.age,
        familiarity: user.familiarity
        // tackingactive (sic, that is the column name) is not used by the app
    });
}

// Save a report (unsafe place)
function dbInsertReport(report) {
    return insertFeature(WFS_CONFIG.layers.report, {
        user_id: report.userId,
        track_id: report.trackId,
        timestamp: report.time,
        geometry: { gml: pointGml(report.lat, report.lng) },
        reason_category: report.category
    });
}

// Save a walked track (MultiLineString, one part per section without a gap)
function dbInsertTrack(track) {
    return insertFeature(WFS_CONFIG.layers.track, {
        user_id: track.userId,
        start_time: track.startTime,
        end_time: track.endTime,
        geometry: { gml: multiLineGml(track.segments) },
        length: track.lengthM
    });
}

// ------- Load reports from the database (all users) -------
//
// Gets all reports via the GeoServer (WFS GetFeature).
// With propertyName we ONLY request the category and the location –
// no user_id, no track_id and no time.
//
// Returns a Promise: list of { lat, lng, category }

function dbLoadReports() {
    // Placeholder mode: there is no database → empty list
    if (!WFS_CONFIG.enabled) return Promise.resolve([]);

    return new Promise(function (resolve, reject) {
        $.ajax({
            type: "GET",
            url: WFS_CONFIG.url,
            dataType: "json",
            data: {
                service: "WFS",
                version: "1.0.0",            // 1.0.0: coordinates always as longitude, latitude
                request: "GetFeature",
                typeName: WFS_CONFIG.workspace + ":" + WFS_CONFIG.layers.report,
                propertyName: "reason_category,geometry",
                outputFormat: "application/json"
            },
            success: function (geojson) {
                let reports = (geojson.features || [])
                    .filter(f => f.geometry && f.geometry.type === "Point")
                    .map(f => ({
                        lng: f.geometry.coordinates[0],
                        lat: f.geometry.coordinates[1],
                        category: f.properties.reason_category || null
                    }));
                resolve(reports);
            },
            error: function (xhr) {
                reject(new Error("Meldungen konnten nicht geladen werden (HTTP-Status " + xhr.status + ")"));
            }
        });
    });
}


// ------- Load the user's own past tracks from the database -------
//
// Gets all tracks with the user_id of the own profile via the GeoServer (WFS GetFeature).
// CQL_FILTER works like a WHERE in SQL: only rows with this user_id.
//
// Returns a Promise: list of tracks, each track = list of parts,
// each part = list of [lat, lng] (as Leaflet needs it)

function dbLoadTracks(userId) {
    // Placeholder mode or no user_id (yet) → nothing to load
    if (!WFS_CONFIG.enabled || userId === null || userId === undefined) return Promise.resolve([]);

    return new Promise(function (resolve, reject) {
        $.ajax({
            type: "GET",
            url: WFS_CONFIG.url,
            dataType: "json",
            data: {
                service: "WFS",
                version: "1.0.0",            // 1.0.0: coordinates always as longitude, latitude
                request: "GetFeature",
                typeName: WFS_CONFIG.workspace + ":" + WFS_CONFIG.layers.track,
                CQL_FILTER: "user_id=" + parseInt(userId, 10),
                propertyName: "geometry",
                outputFormat: "application/json"
            },
            success: function (geojson) {
                let tracks = (geojson.features || [])
                    .filter(f => f.geometry)
                    .map(function (f) {
                        // MultiLineString: several parts; LineString: only one
                        let parts = f.geometry.type === "MultiLineString"
                            ? f.geometry.coordinates
                            : [f.geometry.coordinates];
                        // GeoJSON: [longitude, latitude] → Leaflet: [latitude, longitude]
                        return parts.map(part => part.map(c => [c[1], c[0]]));
                    });
                resolve(tracks);
            },
            error: function (xhr) {
                reject(new Error("Wege konnten nicht geladen werden (HTTP-Status " + xhr.status + ")"));
            }
        });
    });
}


// ------- Procedure: placeholder or real insert -------

// Placeholder mode: store in the browser. Otherwise: WFS transaction to the GeoServer.
function insertFeature(layer, properties) {
    if (!WFS_CONFIG.enabled) {
        storePending(layer, properties);
        return Promise.resolve({ id: null, pending: true });
    }

    let xml = buildInsertXml(layer, properties);
    return sendTransaction(xml).then(function (id) {
        return { id: id, pending: false };
    });
}


// ------- Build the XML for the WFS transaction -------

// Builds the XML for an insert into the layer `layer` with the fields `properties`
function buildInsertXml(layer, properties) {
    let ws = WFS_CONFIG.workspace;
    let fields = "";

    for (let [name, value] of Object.entries(properties)) {
        // Leave out empty values → the database then stores NULL
        if (value === null || value === undefined) continue;

        // Geometry is already finished GML → do not escape. Everything else: escape.
        let content = (typeof value === "object" && value.gml) ? value.gml : escapeXml(value);
        fields += "      <" + ws + ":" + name + ">" + content + "</" + ws + ":" + name + ">\n";
    }

    return '<wfs:Transaction service="WFS" version="1.0.0"\n'
        + '    xmlns:wfs="http://www.opengis.net/wfs"\n'
        + '    xmlns:gml="http://www.opengis.net/gml"\n'
        + '    xmlns:' + ws + '="' + WFS_CONFIG.namespaceUri + '">\n'
        + '  <wfs:Insert>\n'
        + '    <' + ws + ':' + layer + '>\n'
        + fields
        + '    </' + ws + ':' + layer + '>\n'
        + '  </wfs:Insert>\n'
        + '</wfs:Transaction>';
}

// Geometries in GML format. Caution: the order is «longitude,latitude» (x,y)!

// List of {lat, lng} → <gml:coordinates>
function coordinatesGml(points) {
    let coords = points.map(function (p) { return p.lng + "," + p.lat; }).join(" ");
    return '<gml:coordinates decimal="." cs="," ts=" ">' + coords + '</gml:coordinates>';
}

// A point (report)
function pointGml(lat, lng) {
    return '<gml:Point srsName="' + WFS_CONFIG.srsName + '">'
        + coordinatesGml([{ lat: lat, lng: lng }])
        + '</gml:Point>';
}

// A track can have gaps → each part is a separate line
function multiLineGml(segments) {
    let members = segments
        .filter(function (seg) { return seg.length >= 2; }) // a line needs at least 2 points
        .map(function (seg) {
            return '<gml:lineStringMember><gml:LineString>'
                + coordinatesGml(seg)
                + '</gml:LineString></gml:lineStringMember>';
        })
        .join("");

    return '<gml:MultiLineString srsName="' + WFS_CONFIG.srsName + '">' + members + '</gml:MultiLineString>';
}


// ------- Send to the GeoServer and evaluate the response -------

// Sends the XML via POST. Promise: new ID (or null), reject on error.
function sendTransaction(xml) {
    return new Promise(function (resolve, reject) {
        $.ajax({
            type: "POST",
            url: WFS_CONFIG.url,
            dataType: "xml",
            contentType: "text/xml",
            data: xml,
            success: function (response) {
                let exception = findXmlNode(response, "ServiceException");
                if (exception) {
                    console.error("WFS-Transaktion fehlgeschlagen:", exception.textContent);
                    reject(new Error(exception.textContent.trim()));
                    return;
                }

                if (!findXmlNode(response, "SUCCESS")) {
                    console.warn("Antwort erhalten, Erfolg aber nicht bestätigt:",
                        new XMLSerializer().serializeToString(response));
                }

                // The new ID is in the response, e.g. <ogc:FeatureId fid="unsafe_point.12"/>
                let fidNode = findXmlNode(response, "FeatureId");
                resolve(fidNode ? parseFeatureId(fidNode.getAttribute("fid")) : null);
            },
            error: function (xhr) {
                reject(new Error("Server nicht erreichbar (HTTP-Status " + xhr.status + ")"));
            }
        });
    });
}

// Finds an element in the XML response, no matter which prefix (wfs:, ogc:, ...)
function findXmlNode(doc, tagName) {
    let nodes = doc.getElementsByTagNameNS("*", tagName);
    return nodes.length > 0 ? nodes[0] : null;
}

// «unsafe_point.12» → 12
function parseFeatureId(fid) {
    let id = parseInt(String(fid).split(".").pop(), 10);
    return isNaN(id) ? null : id;
}


// ------- Placeholder mode: store temporarily in the browser -------

// Appends an entry to the list in localStorage
function storePending(layer, properties) {
    let entry = {
        layer: layer,
        properties: properties,
        savedAt: new Date().toISOString()
    };
    console.log("Platzhalter-Modus – nicht in die Datenbank geschrieben:", entry);

    try {
        let list = JSON.parse(localStorage.getItem(PENDING_KEY)) || [];
        list.push(entry);
        localStorage.setItem(PENDING_KEY, JSON.stringify(list));
    } catch (err) {
        console.warn("Zwischenspeichern im Browser fehlgeschlagen:", err);
    }
}

// For checking in the browser console
function getPendingData() {
    try {
        return JSON.parse(localStorage.getItem(PENDING_KEY)) || [];
    } catch (err) {
        return [];
    }
}


// ------- Helper function (also used in app.js) -------

// Special characters like & < > would break the XML, so replace them
function escapeXml(text) {
    return String(text)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}
