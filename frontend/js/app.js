// =====================================================================
// app.js – Logic of the Safe Steps app (map, reports, track recording)
//
// Controls everything the user sees and does: map with location, reports
// of unsafe places, recording of the way home, welcome screen and the
// «Anzeigeoptionen» (display options) panel. Data is saved via wfs.js
// (GeoServer); after «Stop» the Flask backend is triggered (config.js) and
// the result is shown on a small map (WMS of the GeoServer).
// Loaded as the last file (see index.html), entry point: onload().
//
// Sections and functions:
//   Settings and state          appState, constants, flag icons
//   App start                   onload()
//   Location                    geoSuccess, geoError, drawMarkers,
//                               goToMyLocation, LocateControl
//   Data from the database      loadReportsFromDB, loadPastTracks
//   Reports                     initNewReport, openModalForReport, closeModal,
//                               saveModalReport, sendReportToDB, flushTrackReports
//   Track recording             initTrackBar, startTracking, startTrackingUi,
//                               attemptStopTracking, stopTracking, discardTracking,
//                               addTrackPoint, noteGap, groupBySegment, drawTrack,
//                               updateTimer, setTrackUi, showTrackHint, hideTrackHint,
//                               requestWakeLock, releaseWakeLock
//   Backup in the browser       saveTrack, clearSavedTrack, restoreTrack
//   Backend (map matching)      backendEnabled, requestMapMatching, hasRouteResult,
//                               routeFeedbackText, showRouteFeedback
//   Result map (WMS)            openRouteModal, closeRouteModal
//   Welcome screen / profile    initOnboarding, openOnboarding, submitOnboarding,
//                               updateUsernameDisplay, loadProfile, saveProfile
//   Display options panel       initOptionsSheet, setSheetOpen, showLayer
//   Dialog and toasts           showDialog, showToast
// =====================================================================


// ------- Settings and state -------

let map;

// Small map in the window «Dein Weg im Vergleich» (route comparison),
// created the first time the window is opened (see openRouteModal)
let routeMap = null;
let routeLayer = null;  // WMS layer with the three lines of one track

// Everything the app keeps track of while running
let appState = {
    // Layers on the map
    markers: null,      // own location (dot, accuracy circle, heading)
    reports: null,      // reports (red flags)
    track: null,        // track that is currently being recorded
    pastTracks: null,   // own past tracks

    // Location
    latLng: null,
    radius: null,
    accuracy: null,
    heading: null,
    hasCentered: false,

    // Track recording
    tracking: false,
    trackPoints: [],    // { lat, lng, time, seg }
    trackGaps: [],      // interruptions of the recording { from, to }
    currentSeg: 0,      // number of the current part
    pendingGap: null,   // interruption that starts a new part at the next point
    lastTick: null,
    hiddenAt: null,     // time when the app went into the background
    trackStart: null,
    timerInterval: null,
    wakeLock: null,

    // Automatic stop when staying at the same place for a long time
    idleAnchor: null,
    autoStopWarned: false,

    // Profile from the welcome screen
    user: null,

    // Reports placed on the map but not filled in yet (empty flag)
    pendingReports: {},

    // Reports saved during a recording.
    // They are only sent to the DB at «Stop», so that they get the track_id of the track.
    trackReports: []
};

// Base map: grey national map of swisstopo (WMTS), used on both maps
const BASEMAP_URL = 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-grau/default/current/3857/{z}/{x}/{y}.jpeg';

// Location query
let geoOptions = { enableHighAccuracy: true, maximumAge: 15000, timeout: 12000 };

// Track recording
const MIN_POINT_DISTANCE = 3;           // m: points closer together are skipped
const MAX_ACCURACY = 50;                // m: less accurate GPS points are ignored
const GAP_SECONDS = 30;                 // s: a longer pause = interruption (new part)
const AUTOSTOP_DIST = 30;               // m: radius that counts as «same place»
const AUTOSTOP_TIME = 30 * 60 * 1000;   // 30 minutes: then stop automatically
const AUTOWARN_TIME = 25 * 60 * 1000;   // 25 minutes: then warn

// Keys in the browser's localStorage
const STORAGE_KEY = "safesteps_track";  // running recording
const PROFILE_KEY = "safesteps_user";   // profile

// Flag icons for reports: filled in / still empty («fill in later»)
const flagIconFull = L.divIcon({ className: 'report-flag', html: '<i class="fa-solid fa-flag"></i>', iconSize: [24, 24], iconAnchor: [5, 22], popupAnchor: [6, -22] });
const flagIconEmpty = L.divIcon({ className: 'report-flag-empty', html: '<i class="fa-regular fa-flag"></i>', iconSize: [24, 24], iconAnchor: [5, 22], popupAnchor: [6, -22] });

// Timers for hiding messages automatically
let trackHintTimeout = null;
let toastTimeout = null;


// ------- App start -------

// Called when the page has loaded (<body onload="onload()">):
// create map and layers, connect buttons, load data.
function onload() {
    if ("geolocation" in navigator) navigator.geolocation.watchPosition(geoSuccess, geoError, geoOptions);
    if (window.DeviceOrientationEvent) window.addEventListener('deviceorientation', e => { appState.heading = e.alpha * (Math.PI / 180); drawMarkers(); });

    map = L.map('map', { zoomControl: false }).setView([47.376750, 8.540721], 16);
    map.addControl(new LocateControl());

    L.control.zoom({ position: 'topright' }).addTo(map);
    appState.markers = L.layerGroup();
    appState.reports = L.layerGroup();
    appState.track = L.layerGroup();
    appState.pastTracks = L.layerGroup();

    L.tileLayer(BASEMAP_URL, { maxZoom: 19 }).addTo(map);

    map.addLayer(appState.pastTracks);
    map.addLayer(appState.track);
    map.addLayer(appState.reports);
    map.addLayer(appState.markers);

    map.on("click", () => setSheetOpen(false));

    // Window «Meldung erfassen» (new report)
    $("#fillInBtn").on("click", initNewReport);
    $("#closeModalBtn").on("click", closeModal); // closing does NOT discard the report (flag stays empty)
    $("#fillInForm").on("submit", e => { e.preventDefault(); saveModalReport(); });

    // Window «Dein Weg im Vergleich» (route comparison after «Stop»): X and «Schliessen»
    $("#closeRouteModalBtn, #routeModalOk").on("click", closeRouteModal);

    initOptionsSheet();
    initTrackBar();
    initOnboarding();
    loadReportsFromDB();
    loadPastTracks();
}


// ------- Location -------

// New GPS location: redraw the dot, store it as a track point while recording,
// centre the map on the location the first time.
function geoSuccess(position) {
    appState.latLng = L.latLng(position.coords.latitude, position.coords.longitude);
    appState.accuracy = position.coords.accuracy;
    appState.radius = position.coords.accuracy / 2;
    drawMarkers();
    $("#error-messages").hide();

    if (appState.tracking) {
        addTrackPoint(appState.latLng, appState.accuracy, position.timestamp);
    }

    if (map && !appState.hasCentered) {
        map.setView(appState.latLng, 17);
        appState.hasCentered = true;
    }
}

// Location not available: show an error message at the top of the map
function geoError(error) {
    let texts = { 1: "Standortzugriff verweigert.", 2: "Standort momentan nicht verfügbar.", 3: "Standortabfrage dauert zu lange." };
    $("#error-messages").text(texts[error.code] || ("Standortfehler: " + error.message)).show();
}

// Draws the own location: accuracy circle, blue dot and heading (if known)
function drawMarkers() {
    if (map && !map.hasLayer(appState.markers)) return;
    if (map && appState.markers && appState.latLng && appState.radius) {
        appState.markers.clearLayers();
        let circle = L.circle(appState.latLng, { radius: appState.radius, stroke: false, fillColor: '#3b7ddd', fillOpacity: 0.15 });
        appState.markers.addLayer(circle);
        let dot = L.circleMarker(appState.latLng, { radius: 8, color: '#ffffff', weight: 3, fillColor: '#3b7ddd', fillOpacity: 1, className: 'location-dot' });
        appState.markers.addLayer(dot);

        if (appState.heading !== null) {
            let radius = appState.radius / 111320;
            let startPointLat = appState.latLng.lat - radius * Math.cos(appState.heading);
            let startPointLng = appState.latLng.lng - radius * Math.sin(appState.heading);
            let endPointLat = appState.latLng.lat - radius * 3 * Math.cos(appState.heading);
            let endPointLng = appState.latLng.lng - radius * 3 * Math.sin(appState.heading);
            appState.markers.addLayer(L.polyline([[startPointLat, startPointLng], [endPointLat, endPointLng]], { color: '#3b7ddd' }));
        }
    }
}

// Location button: move the map to the own location
function goToMyLocation() {
    if (appState.latLng) {
        map.flyTo(appState.latLng, 17);
    } else {
        showToast("Dein Standort ist noch nicht bekannt.");
    }
}

// Dark blue round location button at the top right (custom Leaflet control)
const LocateControl = L.Control.extend({
    options: { position: 'topright' },
    onAdd: function () {
        let btn = L.DomUtil.create('button', 'locate-btn');
        btn.type = 'button';
        btn.title = 'Zu meinem Standort';
        btn.innerHTML = '<i class="fa-solid fa-location-arrow"></i>';
        L.DomEvent.disableClickPropagation(btn);
        L.DomEvent.on(btn, 'click', goToMyLocation);
        return btn;
    }
});


// ------- Show data from the database -------

// Put the reports of all users on the map as red flags
function loadReportsFromDB() {
    dbLoadReports()
        .then(function (reports) {
            reports.forEach(function (r) {
                L.marker([r.lat, r.lng], { icon: flagIconFull })
                    .bindPopup("<b>" + escapeXml(r.category || "Ohne Kategorie") + "</b>")
                    .addTo(appState.reports);
            });
            console.log(reports.length + " Meldungen aus der Datenbank geladen");
        })
        .catch(function (err) {
            console.error(err);
            showToast("Meldungen konnten nicht geladen werden.");
        });
}

// Show the own past tracks (same user_id) as grey lines
function loadPastTracks() {
    appState.pastTracks.clearLayers();
    if (!appState.user || appState.user.user_id === null) return;

    dbLoadTracks(appState.user.user_id)
        .then(function (tracks) {
            tracks.forEach(function (parts) {
                L.polyline(parts, { color: '#8a93a8', weight: 4, opacity: 0.8 }).addTo(appState.pastTracks);
            });
            console.log(tracks.length + " vergangene Wege geladen");
        })
        .catch(function (err) {
            console.error(err);
            showToast("Vergangene Wege konnten nicht geladen werden.");
        });
}


// ------- Reports -------

// Flag button: immediately create a report at the current location (empty flag)
// and open the «Meldung erfassen» window
function initNewReport() {
    if (!appState.latLng) return showDialog({ title: "Standort fehlt", text: "Dein Standort ist noch nicht bekannt." });

    setSheetOpen(false);

    // Create an empty report immediately
    let rId = Date.now().toString();
    appState.pendingReports[rId] = {
        id: rId, lat: appState.latLng.lat, lng: appState.latLng.lng, time: new Date().toISOString(),
        isFilled: false, marker: null
    };

    // Draw an empty marker
    let marker = L.marker([appState.latLng.lat, appState.latLng.lng], { icon: flagIconEmpty }).addTo(appState.reports);
    appState.pendingReports[rId].marker = marker;

    // Clicking the marker opens the window again
    marker.on('click', () => openModalForReport(rId));

    openModalForReport(rId);
}

// Opens the «Meldung erfassen» window for a specific (still empty) report
function openModalForReport(rId) {
    let rep = appState.pendingReports[rId];
    if (!rep) return;

    $("#fillInForm").trigger("reset");
    $("#fillInForm").data("report-id", rId);
    $("#poiModal").removeClass("hidden");
}

// Close the window without saving: the report stays on the map as an empty flag
function closeModal() {
    $("#poiModal").addClass("hidden");
    showToast("Meldung auf der Karte gemerkt. Du kannst sie später ausfüllen.");
}

// «Speichern» (save) in the window: take the category, fill the flag, save the report
function saveModalReport() {
    let rId = $("#fillInForm").data("report-id");
    let rep = appState.pendingReports[rId];
    if (!rep) return;

    // Only one category can be selected (radio buttons); optional
    let category = $("input[name='category']:checked").val() || null;

    rep.category = category;
    rep.isFilled = true;

    // Make the marker filled and bind a popup
    rep.marker.setIcon(flagIconFull);
    rep.marker.off('click');

    rep.marker.bindPopup("<b>" + escapeXml(category || "Ohne Kategorie") + "</b>");

    // Write to the DB
    sendReportToDB(rep);

    delete appState.pendingReports[rId];
    $("#poiModal").addClass("hidden");
    showToast("Meldung vollständig erfasst!");
}

// Write a report to the DB (wfs.js).
// If a recording is running, the report is only collected and saved at «Stop»
// – only then do we know the track_id of the track.
function sendReportToDB(report) {
    let finalReport = {
        userId: appState.user ? appState.user.user_id : null,
        trackId: null,
        time: report.time,
        category: report.category || null,
        lat: report.lat, lng: report.lng
    };

    if (appState.tracking) {
        appState.trackReports.push(finalReport);
        saveTrack(); // also back it up in the browser in case the app is closed
        return;
    }
    dbInsertReport(finalReport).catch(e => console.error(e));
}

// Saves all collected reports with the track_id of the track.
// trackId = null if there is no saved track (discarded, too short, error).
function flushTrackReports(trackId) {
    appState.trackReports.forEach(r => {
        r.trackId = trackId;
        dbInsertReport(r).catch(e => console.error(e));
    });
    appState.trackReports = [];
}


// ------- Track recording -------

// Connect the buttons of the bar, detect interruptions (app in the background),
// restore an interrupted recording
function initTrackBar() {
    $("#trackBtn").on("click", () => appState.tracking ? attemptStopTracking() : startTracking());
    $("#discardBtn").on("click", discardTracking);

    document.addEventListener("visibilitychange", () => {
        if (!appState.tracking) return;
        if (document.visibilityState === "hidden") appState.hiddenAt = Date.now();
        else {
            if (appState.hiddenAt) {
                noteGap(appState.hiddenAt, Date.now());
                appState.hiddenAt = null;
            }
            requestWakeLock();
        }
    });
    window.addEventListener("beforeunload", e => {
        if (appState.tracking) {
            saveTrack();
            e.preventDefault();
            e.returnValue = "";
        }
    });
    restoreTrack();
}

// «Los» (go): start a new recording
function startTracking() {
    appState.tracking = true;
    appState.trackPoints = [];
    appState.trackGaps = [];
    appState.currentSeg = 0;
    appState.pendingGap = null;
    appState.hiddenAt = null;
    appState.trackStart = Date.now();
    appState.idleAnchor = null;
    appState.autoStopWarned = false;
    appState.trackReports = [];

    if (appState.latLng) addTrackPoint(appState.latLng, appState.accuracy, Date.now());
    drawTrack();
    saveTrack();
    startTrackingUi();
}

// Start the timer and switch the interface to «recording running»
function startTrackingUi() {
    appState.lastTick = Date.now();
    updateTimer();
    clearInterval(appState.timerInterval);
    appState.timerInterval = setInterval(updateTimer, 1000);
    setSheetOpen(false);
    setTrackUi(true);
    requestWakeLock();
    showTrackHint();
}

// «Stop»: if there are still empty reports, ask first and save them without a category
async function attemptStopTracking() {
    let pendingCount = Object.keys(appState.pendingReports).length;
    if (pendingCount > 0) {
        let ok = await showDialog({
            title: "Meldungen offen",
            text: `Du hast noch ${pendingCount} unbearbeitete Meldung(en). Möchtest du den Weg trotzdem abschliessen? (Die leeren Orte werden gespeichert)`,
            ok: "Abschliessen", cancel: "Weiter aufzeichnen"
        });
        if (!ok) return;

        // Save the empty reports
        for (let rId in appState.pendingReports) {
            let r = appState.pendingReports[rId];
            r.marker.setIcon(flagIconFull);
            r.marker.off('click');
            sendReportToDB(r);
        }
        appState.pendingReports = {};
    }
    stopTracking();
}

// End the recording: compute the distance, save the track, save the reports with
// track_id, trigger map matching in the backend and show the result
// (first as text in the «Weg beendet» window, then as a map, see openRouteModal)
function stopTracking() {
    appState.tracking = false;
    clearInterval(appState.timerInterval);
    releaseWakeLock();
    setTrackUi(false);
    clearSavedTrack();

    let points = appState.trackPoints;
    if (points.length < 2) {
        flushTrackReports(null); // still save the reports, just without a track
        return showDialog({ title: "Kein Weg", text: "Es wurden zu wenige Punkte aufgezeichnet." });
    }

    // Measure the distance only within the parts (gaps do not count)
    let distance = 0;
    for (let i = 1; i < points.length; i++) {
        if (points[i].seg === points[i - 1].seg) distance += map.distance([points[i - 1].lat, points[i - 1].lng], [points[i].lat, points[i].lng]);
    }

    // Extent of the track: the result map zooms to it (see openRouteModal)
    let bounds = L.latLngBounds(points.map(p => [p.lat, p.lng]));

    let summary = "Dauer: " + $("#timer").text() + "\nDistanz: " + Math.round(distance) + " m";
    // Promise: resolved as soon as the user closes the «Weg beendet» window
    let dialogClosed = showDialog({ title: "Weg beendet", text: summary + (backendEnabled() ? "\n\nUmweg wird berechnet …" : "") });

    dbInsertTrack({
        userId: appState.user ? appState.user.user_id : null,
        startTime: new Date(appState.trackStart).toISOString(),
        endTime: new Date().toISOString(), lengthM: Math.round(distance), segments: groupBySegment(points)
    })
        .then(r => {
            flushTrackReports(r.id);                         // track saved → reports with its ID
            if (r.id !== null) {
                let result = requestMapMatching(r.id);
                result.then(res => { if (backendEnabled()) showRouteFeedback(res, summary); });

                // Result map: only when the window is closed AND the backend is done.
                // Not if a new recording has already been started in the meantime.
                Promise.all([dialogClosed, result]).then(([, res]) => {
                    if (hasRouteResult(res) && !appState.tracking) openRouteModal(r.id, bounds);
                });
            }
            else if (backendEnabled()) showRouteFeedback(null, summary);
            loadPastTracks();                                // show the new track right away among the past ones
        })
        .catch(e => {
            console.error(e);
            flushTrackReports(null);                         // error → reports without a track
            if (backendEnabled()) showRouteFeedback(null, summary);
        });
}

// Trash button: discard the recording (reports are still saved, without a track)
async function discardTracking() {
    let ok = await showDialog({ title: "Aufzeichnung verwerfen?", text: "Dieser Weg wird gelöscht und nicht gespeichert. Deine Meldungen bleiben erhalten.", ok: "Verwerfen", cancel: "Abbrechen" });
    if (!ok) return;

    flushTrackReports(null); // save the reports without a track

    appState.tracking = false;
    clearInterval(appState.timerInterval);
    releaseWakeLock();
    setTrackUi(false);
    clearSavedTrack();
    appState.track.clearLayers();
    $("#timer").text("00:00:00");
    showToast("Weg verworfen.");
}

// New GPS point during the recording: skip inaccurate and too close points,
// start a new part after an interruption, update the auto-stop anchor
function addTrackPoint(latLng, accuracy, time) {
    if (accuracy > MAX_ACCURACY) return;
    let points = appState.trackPoints;

    // Auto-stop: reset the anchor as soon as the user has moved more than AUTOSTOP_DIST
    if (!appState.idleAnchor || map.distance([appState.idleAnchor.lat, appState.idleAnchor.lng], latLng) > AUTOSTOP_DIST) {
        appState.idleAnchor = { lat: latLng.lat, lng: latLng.lng, time: Date.now() };
        appState.autoStopWarned = false; // reset the warning
    }

    if (appState.pendingGap) {
        if (points.length > 0) {
            appState.currentSeg++;
            appState.trackGaps.push(appState.pendingGap);
        }
        appState.pendingGap = null;
    } else if (points.length > 0) {
        if (map.distance([points[points.length - 1].lat, points[points.length - 1].lng], latLng) < MIN_POINT_DISTANCE) return;
    }

    points.push({ lat: latLng.lat, lng: latLng.lng, time: time, seg: appState.currentSeg });
    drawTrack();
    saveTrack();
}

// Remembers an interruption (longer than GAP_SECONDS) between from and to.
// The next point then starts a new part.
function noteGap(from, to) {
    if (to - from < GAP_SECONDS * 1000) return;
    if (appState.pendingGap) {
        appState.pendingGap.from = Math.min(appState.pendingGap.from, from);
        appState.pendingGap.to = Math.max(appState.pendingGap.to, to);
    } else {
        appState.pendingGap = { from: from, to: to };
        showToast("Aufzeichnung war unterbrochen.", 5000);
    }
}

// Group points by part: list of parts, each = list of {lat, lng}
function groupBySegment(points) {
    let segments = [];
    points.forEach(p => {
        if (!segments[p.seg]) segments[p.seg] = [];
        segments[p.seg].push({ lat: p.lat, lng: p.lng });
    });
    return segments.filter(Boolean);
}

// Draws the running track: parts in blue, gaps between them dashed grey
function drawTrack() {
    appState.track.clearLayers();
    let segments = groupBySegment(appState.trackPoints);
    segments.forEach((seg, i) => {
        if (i > 0) L.polyline([segments[i - 1][segments[i - 1].length - 1], seg[0]], { color: '#8a93a8', weight: 3, dashArray: '4 8' }).addTo(appState.track);
        L.polyline(seg, { color: '#3b7ddd', weight: 5, opacity: 0.9 }).addTo(appState.track);
    });
}

// Runs every second: show the timer, detect interruptions, check auto-stop
function updateTimer() {
    let now = Date.now();
    if (appState.lastTick) noteGap(appState.lastTick, now);
    appState.lastTick = now;

    // Auto-stop: warn after 25 min at the same place, stop after 30 min
    if (appState.idleAnchor) {
        let idleTime = now - appState.idleAnchor.time;
        if (idleTime >= AUTOSTOP_TIME) {
            showDialog({ title: "Automatisch gestoppt", text: "Du warst länger als 30 Minuten am selben Ort. Die Aufzeichnung wurde beendet." });
            attemptStopTracking();
            return;
        } else if (idleTime >= AUTOWARN_TIME && !appState.autoStopWarned) {
            let leftMin = Math.ceil((AUTOSTOP_TIME - idleTime) / 60000);
            showToast(`Du bist seit 25 Min am gleichen Ort. Stopp in ${leftMin} Minuten.`, 8000);
            appState.autoStopWarned = true;
        }
    }

    let seconds = Math.floor((now - appState.trackStart) / 1000);
    $("#timer").text([Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60].map(n => String(n).padStart(2, "0")).join(":"));
}

// Switches the bar between «Weg starten» (start) and «Weg beenden» (end)
function setTrackUi(active) {
    $("#trackBar").toggleClass("active", active);
    $("#trackLabel").text(active ? "Weg beenden:" : "Weg starten:");
    $("#trackBtn").text(active ? "Stop" : "Los");
    $("#timer").toggleClass("hidden", !active);
    $("#discardBtn").toggleClass("hidden", !active); // trash button only during the recording
    if (!active) hideTrackHint();
}

// Show the hint «Bitte App & Bildschirm anlassen» (keep app and screen on) for ms milliseconds
function showTrackHint(ms = 10000) {
    $("#trackHint").removeClass("hidden");
    clearTimeout(trackHintTimeout);
    trackHintTimeout = setTimeout(hideTrackHint, ms);
}

// Hide the hint «Bitte App & Bildschirm anlassen»
function hideTrackHint() {
    clearTimeout(trackHintTimeout);
    $("#trackHint").addClass("hidden");
}

// Prevents the screen from turning off during the recording (if the browser supports it)
async function requestWakeLock() {
    if ("wakeLock" in navigator) {
        try {
            appState.wakeLock = await navigator.wakeLock.request("screen");
        } catch (e) {}
    }
}

// The screen may turn off again
function releaseWakeLock() {
    if (appState.wakeLock) {
        appState.wakeLock.release();
        appState.wakeLock = null;
    }
}


// ------- Backup in the browser (in case the app is closed) -------

// Back up the running recording incl. collected reports in localStorage
function saveTrack() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({
            trackStart: appState.trackStart,
            points: appState.trackPoints,
            gaps: appState.trackGaps,
            currentSeg: appState.currentSeg,
            reports: appState.trackReports,
            savedAt: Date.now()
        }));
    } catch (err) {}
}

// Delete the backed-up recording
function clearSavedTrack() {
    try {
        localStorage.removeItem(STORAGE_KEY);
    } catch (err) {}
}

// On start: if there is an interrupted recording, ask whether it should be
// continued or discarded
async function restoreTrack() {
    let saved;
    try {
        saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    } catch (err) {
        return;
    }
    if (!saved || !saved.trackStart) return;
    appState.trackReports = saved.reports || [];
    if (!(await showDialog({ title: "Weg fortsetzen?", text: "Es gibt eine unterbrochene Aufzeichnung.", ok: "Fortsetzen", cancel: "Verwerfen" }))) {
        flushTrackReports(null); // save the reports without a track
        return clearSavedTrack();
    }

    appState.tracking = true;
    appState.trackStart = saved.trackStart;
    appState.trackPoints = saved.points || [];
    appState.trackGaps = saved.gaps || [];
    appState.currentSeg = saved.currentSeg || 0;
    noteGap((appState.trackPoints.length > 0 ? appState.trackPoints[appState.trackPoints.length - 1].time : saved.savedAt), Date.now());
    drawTrack();
    startTrackingUi();
}


// ------- Backend: map matching and feedback on the detour -------

// Is the Flask backend switched on in config.js?
function backendEnabled() {
    return typeof BACKEND_CONFIG !== "undefined" && BACKEND_CONFIG.enabled;
}

// Trigger map matching in the backend (config.js → BACKEND_CONFIG).
// The backend matches the track to the OSM footpath network, computes the shortest path
// and the circuity ratio and stores everything in the database.
// Returns a Promise: the backend's response, or null if the backend is switched off.
function requestMapMatching(trackId) {
    if (!backendEnabled()) return Promise.resolve(null);
    return new Promise(resolve => {
        $.ajax({ url: BACKEND_CONFIG.url + "/map_match/" + trackId, method: "POST", timeout: 180000 })
            .done(res => {
                console.log("Map Matching:", res);
                resolve(res);
            })
            .fail(xhr => {
                console.warn("Map Matching fehlgeschlagen (HTTP-Status " + xhr.status + "):", xhr.responseJSON || "");
                resolve({ status: "error", httpStatus: xhr.status });
            });
    });
}

// Did the backend compute a shortest path for the track (needed for the result map)?
function hasRouteResult(res) {
    return !!res && res.status === "ok" && res.circuity_ratio !== undefined;
}

// Text of the feedback for the user
function routeFeedbackText(res) {
    // 422 = track could not be matched to the network (too short, too few or inaccurate GPS points)
    if (res && res.httpStatus === 422) return "Dein Weg war zu kurz oder das GPS zu ungenau, um den Umweg zu berechnen.";
    if (!res || res.status !== "ok") return "Der Umweg konnte leider nicht berechnet werden.";
    if (res.circuity_ratio === undefined) return "Kein Umweg berechnet (z. B. weil Start und Ziel am selben Ort liegen).";
    let walked = Math.round(res.matched_length_m), shortest = Math.round(res.shortest_length_m);
    if (res.detour_percent < 5) return "Du bist fast den kürzesten Weg gegangen (" + walked + " m, kürzester Weg " + shortest + " m).";
    return "Der kürzeste Weg wäre " + (walked - shortest) + " m kürzer gewesen (" + shortest + " m statt " + walked + " m, " + Math.round(res.detour_percent) + " % Umweg).";
}

// Shows the result in the «Weg beendet» window if it is still open, otherwise as a toast at the bottom.
// If there is a result map, the window points to it (it opens after «OK»).
function showRouteFeedback(res, summary) {
    let text = routeFeedbackText(res);
    let dialogOpen = !$("#dialog").hasClass("hidden") && $("#dialogTitle").text() === "Weg beendet";
    if (dialogOpen) $("#dialogText").text(summary + "\n\n" + text + (hasRouteResult(res) ? "\n\nNach «OK» siehst du deinen Weg auf der Karte." : ""));
    else showToast(text, 8000);
}


// ------- Result map: window «Dein Weg im Vergleich» (route comparison, WMS) -------

// Opens the window with a small map of ONE track: recorded track, map-matched track
// and shortest path. The GeoServer draws all three layers into one image (WMS GetMap,
// address and styles in config.js → WMS_CONFIG). CQL_FILTER restricts each layer to
// this track (one filter per layer, separated by «;»).
// bounds: extent of the recorded track, the map zooms to it.
function openRouteModal(trackId, bounds) {
    $("#routeModal").removeClass("hidden");

    // Create the small map only the first time, then reuse it
    if (!routeMap) {
        routeMap = L.map('routeMap', { attributionControl: false });
        L.tileLayer(BASEMAP_URL, { maxZoom: 19 }).addTo(routeMap);
    }

    // Replace the lines of the previous track
    if (routeLayer) routeMap.removeLayer(routeLayer);
    let ws = WFS_CONFIG.workspace, layers = WFS_CONFIG.layers, styles = WMS_CONFIG.styles;
    let filter = "track_id=" + parseInt(trackId, 10);
    // actual_track: track_id is the primary key → the GeoServer only knows it as feature ID («actual_track.39»)
    let fidFilter = "IN ('" + layers.track + "." + parseInt(trackId, 10) + "')";
    routeLayer = L.tileLayer.wms(WMS_CONFIG.url, {
        // Order = drawing order: shortest path at the bottom, recorded track on top
        layers: [layers.shortestPath, layers.matchedTrack, layers.track].map(name => ws + ":" + name).join(","),
        styles: [styles.shortest, styles.matched, styles.actual].join(","),
        CQL_FILTER: [filter, filter, fidFilter].join(";"),
        format: "image/png",
        transparent: true,
        version: "1.1.1",
        maxZoom: 19
    }).addTo(routeMap);

    // The window was hidden until now → Leaflet has to recalculate the map size
    // before it can zoom to the track
    setTimeout(() => {
        routeMap.invalidateSize();
        routeMap.fitBounds(bounds, { padding: [20, 20], maxZoom: 18 });
    }, 50);
}

// Close the window (the main map is not changed)
function closeRouteModal() {
    $("#routeModal").addClass("hidden");
}


// ------- Welcome screen / profile -------

// Connect buttons, load the profile from the browser; without a profile show the welcome screen
function initOnboarding() {
    $("#onboardingForm").on("submit", e => { e.preventDefault(); submitOnboarding(); });
    $("#closeOnboardingBtn").on("click", () => $("#onboarding").addClass("hidden"));
    $("#editProfileBtn").on("click", () => { setSheetOpen(false); openOnboarding(true); });
    appState.user = loadProfile();

    if (!appState.user) openOnboarding(false);
    else updateUsernameDisplay();
}

// Open the welcome screen: new (editMode = false) or «Meine Angaben ändern» (edit details, true)
function openOnboarding(editMode) {
    let form = $("#onboardingForm");
    form.trigger("reset");
    form.data("editMode", editMode);
    if (appState.user) {
        $("#username").val(appState.user.username);
        $("#gender").val(appState.user.gender);
        $("#age").val(appState.user.age);
        $("input[name='familiarity'][value='" + appState.user.familiarity + "']").prop("checked", true);
        $("#consent").prop("checked", appState.user.consent === true);
    }
    $("#onboardingTitle").text(editMode ? "Meine Angaben" : "Willkommen bei Safe Steps");
    $("#onboardingSubmit").text(editMode ? "Speichern" : "Starten");
    $("#closeOnboardingBtn").toggle(editMode);
    $("#onboarding").removeClass("hidden");
}

// Check the details, save them in the browser and (only the first time) write the user to the DB
function submitOnboarding() {
    let username = $("#username").val().trim();
    let gender = $("#gender").val();
    let age = parseInt($("#age").val(), 10);
    let familiarity = $("input[name='familiarity']:checked").val();
    let consent = $("#consent").prop("checked");

    if (!username || !gender || isNaN(age) || familiarity === undefined) return showDialog({ title: "Angaben fehlen", text: "Bitte beantworte alle Fragen." });
    if (age < 10 || age > 110) return showDialog({ title: "Alter prüfen", text: "Bitte gib dein Alter als Zahl ein." });
    if (!consent) return showDialog({ title: "Einwilligung fehlt", text: "Ohne dein Einverständnis können wir keine Daten speichern." });

    let editMode = $("#onboardingForm").data("editMode");
    appState.user = {
        user_id: appState.user ? appState.user.user_id : null,
        username: username, gender: gender, age: age, familiarity: familiarity === "true", consent: true,
        created_at: appState.user ? appState.user.created_at : new Date().toISOString()
    };
    saveProfile(appState.user);
    updateUsernameDisplay();

    if (!editMode) {
        dbInsertUser(appState.user)
            .then(r => {
                if (r.id !== null) {
                    appState.user.user_id = r.id;
                    saveProfile(appState.user);
                }
            })
            .catch(e => console.error(e));
    }
    $("#onboarding").addClass("hidden");
    showToast(editMode ? "Angaben gespeichert." : "Danke! Du kannst jetzt loslegen.");
}

// Show the username at the top left of the map
function updateUsernameDisplay() {
    if (appState.user && appState.user.username) {
        $("#topUsername").html('<i class="fa-solid fa-user"></i> ' + escapeXml(appState.user.username)).removeClass("hidden");
    }
}

// Read the profile from localStorage (null if there is none)
function loadProfile() {
    try {
        return JSON.parse(localStorage.getItem(PROFILE_KEY));
    } catch (e) {
        return null;
    }
}

// Save the profile in localStorage
function saveProfile(user) {
    try {
        localStorage.setItem(PROFILE_KEY, JSON.stringify(user));
    } catch (e) {}
}


// ------- Panel «Anzeigeoptionen» (display options) -------

// Connect the switches, the info button and opening/closing (tap or swipe)
function initOptionsSheet() {
    $("#toggleReports").prop("checked", true);
    $("#toggleLocation").prop("checked", true);
    $("#togglePastTracks").prop("checked", false); // past tracks off by default
    showLayer(appState.reports, true);
    showLayer(appState.markers, true);
    showLayer(appState.pastTracks, false);

    // Open/close: tap on the header or swipe up / down
    $("#sheetHandle").on("click", () => setSheetOpen(!$("#optionsSheet").hasClass("open")));
    let startY = null;
    $("#sheetHandle").on("touchstart", e => startY = e.originalEvent.touches[0].clientY);
    $("#sheetHandle").on("touchend", e => {
        if (startY === null) return;
        let dY = e.originalEvent.changedTouches[0].clientY - startY;
        if (dY < -30) setSheetOpen(true);
        if (dY > 30) setSheetOpen(false);
        startY = null;
    });

    // Switches for the layers
    $("#toggleReports").on("change", function () { showLayer(appState.reports, this.checked); });
    $("#togglePastTracks").on("change", function () { showLayer(appState.pastTracks, this.checked); });
    $("#toggleLocation").on("change", function () { showLayer(appState.markers, this.checked); if (this.checked) drawMarkers(); });

    // Info button: window «So funktioniert Safe Steps» (how it works)
    $("#infoBtn").on("click", function () {
        setSheetOpen(false);
        $("#infoModal").removeClass("hidden");
    });

    $("#closeInfoBtn").on("click", function () {
        $("#infoModal").addClass("hidden");
    });
}

// Open or close the panel
function setSheetOpen(open) {
    $("#optionsSheet").toggleClass("open", open);
    $("#sheetHandle").attr("aria-expanded", open);
}

// Show or hide a layer on the map
function showLayer(layer, visible) {
    visible ? map.addLayer(layer) : map.removeLayer(layer);
}


// ------- Dialog and toasts -------

// Custom dialog window (instead of alert/confirm).
// options: { title, text, ok, cancel } – without cancel only one button.
// Returns a Promise: true for OK, false for cancel.
function showDialog(options) {
    return new Promise(resolve => {
        $("#dialogTitle").text(options.title || "");
        $("#dialogText").text(options.text || "");
        $("#dialogOk").text(options.ok || "OK");
        if (options.cancel) $("#dialogCancel").text(options.cancel).show();
        else $("#dialogCancel").hide();
        $("#dialog").removeClass("hidden");
        $("#dialogOk").trigger("focus");
        let close = res => {
            $("#dialog").addClass("hidden");
            $("#dialogOk, #dialogCancel").off("click");
            resolve(res);
        };
        $("#dialogOk").on("click", () => close(true));
        $("#dialogCancel").on("click", () => close(false));
    });
}

// Short message at the bottom of the map, disappears after ms milliseconds (default 4 s)
function showToast(text, ms) {
    $("#toast").text(text).addClass("visible");
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => $("#toast").removeClass("visible"), ms || 4000);
}
