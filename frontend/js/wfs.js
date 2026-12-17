// =====================================================================
// wfs.js – Datenbank-Zugriff der App über den GeoServer (WFS / WFS-T)
//
// Schreibt Meldungen, Wege und User per WFS-Transaktion (WFS-T) in die
// Datenbank und lädt Meldungen und eigene Wege per WFS GetFeature.
// Die Adressen und Layer-Namen stehen in config.js (WFS_CONFIG).
//
// Funktionen, die app.js aufruft:
//   dbInsertUser(user)      → Tabelle user
//   dbInsertReport(report)  → Tabelle unsafe_point
//   dbInsertTrack(track)    → Tabelle actual_track
//   dbLoadReports()         ← alle Meldungen (nur Kategorie und Ort)
//   dbLoadTracks(userId)    ← eigene vergangene Wege
//   escapeXml(text)         Sonderzeichen ersetzen (auch für HTML in app.js)
//
// Interne Hilfsfunktionen:
//   insertFeature           Platzhalter-Modus oder echter Insert
//   buildInsertXml          XML für die WFS-Transaktion bauen
//   coordinatesGml, pointGml, multiLineGml   Geometrien als GML
//   sendTransaction         XML an den GeoServer schicken, neue ID auslesen
//   findXmlNode, parseFeatureId              Antwort auswerten
//   storePending, getPendingData             Platzhalter-Modus (localStorage)
//
// Die Insert-Funktionen geben ein Promise zurück:
//   Erfolg: { id, pending }  id = neue ID aus der Datenbank (oder null)
//                            pending = true, wenn nur im Browser zwischengespeichert
//   Fehler: Error mit einer Meldung
//
// Platzhalter-Modus (WFS_CONFIG.enabled = false, siehe config.js):
// Nichts geht an den Server. Die Daten landen im Browser (localStorage, Schlüssel
// «safesteps_pending») und in der Konsole. Anschauen in der Browser-Konsole mit:
//   getPendingData()
// =====================================================================

const PENDING_KEY = "safesteps_pending";


// ------- Daten speichern (Insert) -------
//
// Die Felder stehen in derselben Reihenfolge wie die Spalten in der Tabelle
// (inkl. geometry). user_id, track_id und unsafe_point_id fehlen absichtlich:
// Diese IDs vergibt die Datenbank selbst.
// Werte, die null sind, werden weggelassen → in der Datenbank steht dann NULL.

// Neuen User anlegen (Angaben aus dem Start-Bildschirm)
function dbInsertUser(user) {
    return insertFeature(WFS_CONFIG.layers.user, {
        username: user.username,
        gender: user.gender,
        age: user.age,
        familiarity: user.familiarity
        // tackingactive (sic, so heisst die Spalte) wird von der App nicht verwendet
    });
}

// Meldung (unsicherer Ort) speichern
function dbInsertReport(report) {
    return insertFeature(WFS_CONFIG.layers.report, {
        user_id: report.userId,
        track_id: report.trackId,
        timestamp: report.time,
        geometry: { gml: pointGml(report.lat, report.lng) },
        reason_category: report.category
    });
}

// Gelaufenen Weg speichern (MultiLineString, ein Teilstück pro Abschnitt ohne Lücke)
function dbInsertTrack(track) {
    return insertFeature(WFS_CONFIG.layers.track, {
        user_id: track.userId,
        start_time: track.startTime,
        end_time: track.endTime,
        geometry: { gml: multiLineGml(track.segments) },
        length: track.lengthM
    });
}

// ------- Meldungen aus der Datenbank laden (alle User) -------
//
// Holt alle Meldungen über den GeoServer (WFS GetFeature).
// Mit propertyName fragen wir NUR die Kategorie und den Ort ab –
// keine user_id, keine track_id und keine Zeit.
//
// Gibt ein Promise zurück: Liste von { lat, lng, category }

function dbLoadReports() {
    // Platzhalter-Modus: es gibt keine Datenbank → leere Liste
    if (!WFS_CONFIG.enabled) return Promise.resolve([]);

    return new Promise(function (resolve, reject) {
        $.ajax({
            type: "GET",
            url: WFS_CONFIG.url,
            dataType: "json",
            data: {
                service: "WFS",
                version: "1.0.0",            // 1.0.0: Koordinaten immer als Länge, Breite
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


// ------- Eigene vergangene Wege aus der Datenbank laden -------
//
// Holt alle Wege mit der user_id des eigenen Profils über den GeoServer (WFS GetFeature).
// CQL_FILTER wirkt wie ein WHERE in SQL: nur Zeilen mit dieser user_id.
//
// Gibt ein Promise zurück: Liste von Wegen, jeder Weg = Liste von Teilstücken,
// jedes Teilstück = Liste von [lat, lng] (so wie Leaflet es braucht)

function dbLoadTracks(userId) {
    // Platzhalter-Modus oder (noch) keine user_id → nichts zu laden
    if (!WFS_CONFIG.enabled || userId === null || userId === undefined) return Promise.resolve([]);

    return new Promise(function (resolve, reject) {
        $.ajax({
            type: "GET",
            url: WFS_CONFIG.url,
            dataType: "json",
            data: {
                service: "WFS",
                version: "1.0.0",            // 1.0.0: Koordinaten immer als Länge, Breite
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
                        // MultiLineString: mehrere Teilstücke; LineString: nur eines
                        let parts = f.geometry.type === "MultiLineString"
                            ? f.geometry.coordinates
                            : [f.geometry.coordinates];
                        // GeoJSON: [Länge, Breite] → Leaflet: [Breite, Länge]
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


// ------- Ablauf: Platzhalter oder echter Insert -------

// Platzhalter-Modus: im Browser speichern. Sonst: WFS-Transaktion an den GeoServer.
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


// ------- XML für die WFS-Transaktion bauen -------

// Baut das XML für einen Insert in den Layer layer mit den Feldern properties
function buildInsertXml(layer, properties) {
    let ws = WFS_CONFIG.workspace;
    let fields = "";

    for (let [name, value] of Object.entries(properties)) {
        // Leere Werte weglassen → in der Datenbank steht dann NULL
        if (value === null || value === undefined) continue;

        // Geometrie ist schon fertiges GML → nicht escapen. Alles andere schon.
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

// Geometrien im GML-Format. Achtung: Reihenfolge ist «Länge,Breite» (x,y)!

// Liste von {lat, lng} → <gml:coordinates>
function coordinatesGml(points) {
    let coords = points.map(function (p) { return p.lng + "," + p.lat; }).join(" ");
    return '<gml:coordinates decimal="." cs="," ts=" ">' + coords + '</gml:coordinates>';
}

// Ein Punkt (Meldung)
function pointGml(lat, lng) {
    return '<gml:Point srsName="' + WFS_CONFIG.srsName + '">'
        + coordinatesGml([{ lat: lat, lng: lng }])
        + '</gml:Point>';
}

// Ein Weg kann Lücken haben → jedes Teilstück ist eine eigene Linie
function multiLineGml(segments) {
    let members = segments
        .filter(function (seg) { return seg.length >= 2; }) // eine Linie braucht mind. 2 Punkte
        .map(function (seg) {
            return '<gml:lineStringMember><gml:LineString>'
                + coordinatesGml(seg)
                + '</gml:LineString></gml:lineStringMember>';
        })
        .join("");

    return '<gml:MultiLineString srsName="' + WFS_CONFIG.srsName + '">' + members + '</gml:MultiLineString>';
}


// ------- An den GeoServer schicken und Antwort auswerten -------

// Schickt das XML per POST. Promise: neue ID (oder null), bei Fehler reject.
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

                // Die neue ID steht in der Antwort, z. B. <ogc:FeatureId fid="unsafe_point.12"/>
                let fidNode = findXmlNode(response, "FeatureId");
                resolve(fidNode ? parseFeatureId(fidNode.getAttribute("fid")) : null);
            },
            error: function (xhr) {
                reject(new Error("Server nicht erreichbar (HTTP-Status " + xhr.status + ")"));
            }
        });
    });
}

// Sucht ein Element in der XML-Antwort, egal mit welchem Präfix (wfs:, ogc:, ...)
function findXmlNode(doc, tagName) {
    let nodes = doc.getElementsByTagNameNS("*", tagName);
    return nodes.length > 0 ? nodes[0] : null;
}

// «unsafe_point.12» → 12
function parseFeatureId(fid) {
    let id = parseInt(String(fid).split(".").pop(), 10);
    return isNaN(id) ? null : id;
}


// ------- Platzhalter-Modus: im Browser zwischenspeichern -------

// Hängt einen Eintrag an die Liste im localStorage an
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

// Zum Nachschauen in der Browser-Konsole
function getPendingData() {
    try {
        return JSON.parse(localStorage.getItem(PENDING_KEY)) || [];
    } catch (err) {
        return [];
    }
}


// ------- Hilfsfunktion (wird auch in app.js verwendet) -------

// Sonderzeichen wie & < > würden das XML kaputt machen, darum ersetzen
function escapeXml(text) {
    return String(text)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}
