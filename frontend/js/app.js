// =====================================================================
// app.js – Logik der Safe-Steps-App (Karte, Meldungen, Wegaufzeichnung)
//
// Steuert alles, was die Nutzerin / der Nutzer sieht und tut: Karte mit
// Standort, Meldungen unsicherer Orte, Aufzeichnung des Heimwegs, Start-
// Bildschirm und Panel «Anzeigeoptionen». Gespeichert wird über wfs.js
// (GeoServer), nach «Stop» wird das Flask-Backend angestossen (config.js).
// Wird als letzte Datei geladen (siehe index.html), Start: onload().
//
// Abschnitte und Funktionen:
//   Einstellungen und Zustand   appState, Konstanten, Fahnen-Icons
//   Start der App               onload()
//   Standort                    geoSuccess, geoError, drawMarkers,
//                               goToMyLocation, LocateControl
//   Daten aus der Datenbank     loadReportsFromDB, loadPastTracks
//   Meldungen erfassen          initNewReport, openModalForReport, closeModal,
//                               saveModalReport, sendReportToDB, flushTrackReports
//   Weg aufzeichnen             initTrackBar, startTracking, startTrackingUi,
//                               attemptStopTracking, stopTracking, discardTracking,
//                               addTrackPoint, noteGap, groupBySegment, drawTrack,
//                               updateTimer, setTrackUi, showTrackHint, hideTrackHint,
//                               requestWakeLock, releaseWakeLock
//   Weg im Browser sichern      saveTrack, clearSavedTrack, restoreTrack
//   Backend (Map Matching)      backendEnabled, requestMapMatching,
//                               routeFeedbackText, showRouteFeedback
//   Start-Bildschirm / Profil   initOnboarding, openOnboarding, submitOnboarding,
//                               updateUsernameDisplay, loadProfile, saveProfile
//   Panel «Anzeigeoptionen»     initOptionsSheet, setSheetOpen, showLayer
//   Dialog und Hinweise         showDialog, showToast
// =====================================================================


// ------- Einstellungen und Zustand -------

let map;

// Alles, was sich die App während der Laufzeit merkt
let appState = {
    // Ebenen auf der Karte
    markers: null,      // eigener Standort (Punkt, Genauigkeitskreis, Blickrichtung)
    reports: null,      // Meldungen (rote Fahnen)
    track: null,        // Weg, der gerade aufgezeichnet wird
    pastTracks: null,   // eigene vergangene Wege

    // Standort
    latLng: null,
    radius: null,
    accuracy: null,
    heading: null,
    hasCentered: false,

    // Wegaufzeichnung
    tracking: false,
    trackPoints: [],    // { lat, lng, time, seg }
    trackGaps: [],      // Unterbrüche der Aufzeichnung { from, to }
    currentSeg: 0,      // Nummer des aktuellen Teilstücks
    pendingGap: null,   // Unterbruch, der beim nächsten Punkt ein neues Teilstück startet
    lastTick: null,
    hiddenAt: null,     // Zeitpunkt, an dem die App in den Hintergrund ging
    trackStart: null,
    timerInterval: null,
    wakeLock: null,

    // Automatischer Stopp, wenn man lange am selben Ort bleibt
    idleAnchor: null,
    autoStopWarned: false,

    // Profil aus dem Start-Bildschirm
    user: null,

    // Meldungen, die auf der Karte gesetzt, aber noch nicht ausgefüllt sind (leere Fahne)
    pendingReports: {},

    // Meldungen, die während einer Aufzeichnung gespeichert wurden.
    // Sie gehen erst bei «Stop» an die DB, damit sie die track_id des Wegs bekommen.
    trackReports: []
};

// Standortabfrage
let geoOptions = { enableHighAccuracy: true, maximumAge: 15000, timeout: 12000 };

// Wegaufzeichnung
const MIN_POINT_DISTANCE = 3;           // m: näher beieinander liegende Punkte werden ausgelassen
const MAX_ACCURACY = 50;                // m: ungenauere GPS-Punkte werden ignoriert
const GAP_SECONDS = 30;                 // s: längere Pause = Unterbruch (neues Teilstück)
const AUTOSTOP_DIST = 30;               // m: Radius, der als «am selben Ort» gilt
const AUTOSTOP_TIME = 30 * 60 * 1000;   // 30 Minuten: dann automatisch stoppen
const AUTOWARN_TIME = 25 * 60 * 1000;   // 25 Minuten: dann warnen

// Schlüssel im localStorage des Browsers
const STORAGE_KEY = "safesteps_track";  // laufende Aufzeichnung
const PROFILE_KEY = "safesteps_user";   // Profil

// Fahnen-Icons für Meldungen: ausgefüllt / noch leer («später ausfüllen»)
const flagIconFull = L.divIcon({ className: 'report-flag', html: '<i class="fa-solid fa-flag"></i>', iconSize: [24, 24], iconAnchor: [5, 22], popupAnchor: [6, -22] });
const flagIconEmpty = L.divIcon({ className: 'report-flag-empty', html: '<i class="fa-regular fa-flag"></i>', iconSize: [24, 24], iconAnchor: [5, 22], popupAnchor: [6, -22] });

// Timer für das automatische Ausblenden von Hinweisen
let trackHintTimeout = null;
let toastTimeout = null;


// ------- Start der App -------

// Wird beim Laden der Seite aufgerufen (<body onload="onload()">):
// Karte und Ebenen anlegen, Knöpfe verbinden, Daten laden.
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

    L.tileLayer('https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-grau/default/current/3857/{z}/{x}/{y}.jpeg', { maxZoom: 19 }).addTo(map);

    map.addLayer(appState.pastTracks);
    map.addLayer(appState.track);
    map.addLayer(appState.reports);
    map.addLayer(appState.markers);

    map.on("click", () => setSheetOpen(false));

    // Fenster «Meldung erfassen»
    $("#fillInBtn").on("click", initNewReport);
    $("#closeModalBtn").on("click", closeModal); // Schliessen verwirft die Meldung NICHT (Fahne bleibt leer)
    $("#fillInForm").on("submit", e => { e.preventDefault(); saveModalReport(); });

    initOptionsSheet();
    initTrackBar();
    initOnboarding();
    loadReportsFromDB();
    loadPastTracks();
}


// ------- Standort -------

// Neuer GPS-Standort: Punkt neu zeichnen, bei Aufzeichnung als Wegpunkt speichern,
// beim ersten Mal die Karte auf den Standort zentrieren.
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

// Standort nicht verfügbar: Fehlermeldung oben auf der Karte anzeigen
function geoError(error) {
    let texts = { 1: "Standortzugriff verweigert.", 2: "Standort momentan nicht verfügbar.", 3: "Standortabfrage dauert zu lange." };
    $("#error-messages").text(texts[error.code] || ("Standortfehler: " + error.message)).show();
}

// Zeichnet den eigenen Standort: Genauigkeitskreis, blauer Punkt und Blickrichtung (falls bekannt)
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

// Standort-Knopf: Karte zum eigenen Standort bewegen
function goToMyLocation() {
    if (appState.latLng) {
        map.flyTo(appState.latLng, 17);
    } else {
        showToast("Dein Standort ist noch nicht bekannt.");
    }
}

// Dunkelblauer runder Standort-Knopf oben rechts (eigenes Leaflet-Control)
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


// ------- Daten aus der Datenbank anzeigen -------

// Meldungen aller User als rote Fahnen auf die Karte setzen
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

// Eigene vergangene Wege (gleiche user_id) als graue Linien anzeigen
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


// ------- Meldungen erfassen -------

// Fahnen-Knopf: Meldung am aktuellen Standort sofort anlegen (leere Fahne)
// und das Fenster «Meldung erfassen» öffnen
function initNewReport() {
    if (!appState.latLng) return showDialog({ title: "Standort fehlt", text: "Dein Standort ist noch nicht bekannt." });

    setSheetOpen(false);

    // Leere Meldung sofort anlegen
    let rId = Date.now().toString();
    appState.pendingReports[rId] = {
        id: rId, lat: appState.latLng.lat, lng: appState.latLng.lng, time: new Date().toISOString(),
        isFilled: false, marker: null
    };

    // Leeren Marker zeichnen
    let marker = L.marker([appState.latLng.lat, appState.latLng.lng], { icon: flagIconEmpty }).addTo(appState.reports);
    appState.pendingReports[rId].marker = marker;

    // Marker-Klick öffnet das Fenster wieder
    marker.on('click', () => openModalForReport(rId));

    openModalForReport(rId);
}

// Öffnet das Fenster «Meldung erfassen» für eine bestimmte (noch leere) Meldung
function openModalForReport(rId) {
    let rep = appState.pendingReports[rId];
    if (!rep) return;

    $("#fillInForm").trigger("reset");
    $("#fillInForm").data("report-id", rId);
    $("#poiModal").removeClass("hidden");
}

// Fenster schliessen, ohne zu speichern: Meldung bleibt als leere Fahne auf der Karte
function closeModal() {
    $("#poiModal").addClass("hidden");
    showToast("Meldung auf der Karte gemerkt. Du kannst sie später ausfüllen.");
}

// «Speichern» im Fenster: Kategorie übernehmen, Fahne füllen, Meldung speichern
function saveModalReport() {
    let rId = $("#fillInForm").data("report-id");
    let rep = appState.pendingReports[rId];
    if (!rep) return;

    // Nur eine Kategorie wählbar (Radio-Buttons); nicht zwingend
    let category = $("input[name='category']:checked").val() || null;

    rep.category = category;
    rep.isFilled = true;

    // Marker voll machen und Popup binden
    rep.marker.setIcon(flagIconFull);
    rep.marker.off('click');

    rep.marker.bindPopup("<b>" + escapeXml(category || "Ohne Kategorie") + "</b>");

    // In DB schreiben
    sendReportToDB(rep);

    delete appState.pendingReports[rId];
    $("#poiModal").addClass("hidden");
    showToast("Meldung vollständig erfasst!");
}

// Meldung in die DB schreiben (wfs.js).
// Läuft gerade eine Aufzeichnung, wird die Meldung nur gesammelt und erst bei «Stop»
// gespeichert – erst dann kennen wir die track_id des Wegs.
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
        saveTrack(); // auch im Browser sichern, falls die App geschlossen wird
        return;
    }
    dbInsertReport(finalReport).catch(e => console.error(e));
}

// Speichert alle gesammelten Meldungen mit der track_id des Wegs.
// trackId = null, wenn es keinen gespeicherten Weg gibt (verworfen, zu kurz, Fehler).
function flushTrackReports(trackId) {
    appState.trackReports.forEach(r => {
        r.trackId = trackId;
        dbInsertReport(r).catch(e => console.error(e));
    });
    appState.trackReports = [];
}


// ------- Weg aufzeichnen -------

// Knöpfe der Leiste verbinden, Unterbrüche (App im Hintergrund) erkennen,
// eine unterbrochene Aufzeichnung wiederherstellen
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

// «Los»: neue Aufzeichnung beginnen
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

// Timer starten und Oberfläche auf «Aufzeichnung läuft» umstellen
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

// «Stop»: Gibt es noch leere Meldungen, zuerst nachfragen und diese ohne Kategorie speichern
async function attemptStopTracking() {
    let pendingCount = Object.keys(appState.pendingReports).length;
    if (pendingCount > 0) {
        let ok = await showDialog({
            title: "Meldungen offen",
            text: `Du hast noch ${pendingCount} unbearbeitete Meldung(en). Möchtest du den Weg trotzdem abschliessen? (Die leeren Orte werden gespeichert)`,
            ok: "Abschliessen", cancel: "Weiter aufzeichnen"
        });
        if (!ok) return;

        // Leere Meldungen speichern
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

// Aufzeichnung beenden: Distanz berechnen, Weg speichern, Meldungen mit track_id
// speichern, Map Matching im Backend anstossen und das Ergebnis anzeigen
function stopTracking() {
    appState.tracking = false;
    clearInterval(appState.timerInterval);
    releaseWakeLock();
    setTrackUi(false);
    clearSavedTrack();

    let points = appState.trackPoints;
    if (points.length < 2) {
        flushTrackReports(null); // Meldungen trotzdem speichern, nur ohne Weg
        return showDialog({ title: "Kein Weg", text: "Es wurden zu wenige Punkte aufgezeichnet." });
    }

    // Distanz nur innerhalb der Teilstücke messen (Lücken zählen nicht)
    let distance = 0;
    for (let i = 1; i < points.length; i++) {
        if (points[i].seg === points[i - 1].seg) distance += map.distance([points[i - 1].lat, points[i - 1].lng], [points[i].lat, points[i].lng]);
    }

    let summary = "Dauer: " + $("#timer").text() + "\nDistanz: " + Math.round(distance) + " m";
    showDialog({ title: "Weg beendet", text: summary + (backendEnabled() ? "\n\nUmweg wird berechnet …" : "") });

    dbInsertTrack({
        userId: appState.user ? appState.user.user_id : null,
        startTime: new Date(appState.trackStart).toISOString(),
        endTime: new Date().toISOString(), lengthM: Math.round(distance), segments: groupBySegment(points)
    })
        .then(r => {
            flushTrackReports(r.id);                         // Weg gespeichert → Meldungen mit seiner ID
            if (r.id !== null) requestMapMatching(r.id).then(res => { if (backendEnabled()) showRouteFeedback(res, summary); });
            else if (backendEnabled()) showRouteFeedback(null, summary);
            loadPastTracks();                                // neuen Weg gleich bei den vergangenen anzeigen
        })
        .catch(e => {
            console.error(e);
            flushTrackReports(null);                         // Fehler → Meldungen ohne Weg
            if (backendEnabled()) showRouteFeedback(null, summary);
        });
}

// Mülleimer: Aufzeichnung verwerfen (Meldungen werden trotzdem gespeichert, ohne Weg)
async function discardTracking() {
    let ok = await showDialog({ title: "Aufzeichnung verwerfen?", text: "Dieser Weg wird gelöscht und nicht gespeichert. Deine Meldungen bleiben erhalten.", ok: "Verwerfen", cancel: "Abbrechen" });
    if (!ok) return;

    flushTrackReports(null); // Meldungen ohne Weg speichern

    appState.tracking = false;
    clearInterval(appState.timerInterval);
    releaseWakeLock();
    setTrackUi(false);
    clearSavedTrack();
    appState.track.clearLayers();
    $("#timer").text("00:00:00");
    showToast("Weg verworfen.");
}

// Neuer GPS-Punkt während der Aufzeichnung: ungenaue und zu nahe Punkte auslassen,
// nach einem Unterbruch ein neues Teilstück beginnen, Auto-Stopp-Anker nachführen
function addTrackPoint(latLng, accuracy, time) {
    if (accuracy > MAX_ACCURACY) return;
    let points = appState.trackPoints;

    // Auto-Stopp: Anker neu setzen, sobald man sich mehr als AUTOSTOP_DIST bewegt hat
    if (!appState.idleAnchor || map.distance([appState.idleAnchor.lat, appState.idleAnchor.lng], latLng) > AUTOSTOP_DIST) {
        appState.idleAnchor = { lat: latLng.lat, lng: latLng.lng, time: Date.now() };
        appState.autoStopWarned = false; // Warnung zurücksetzen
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

// Merkt sich einen Unterbruch (länger als GAP_SECONDS) zwischen from und to.
// Der nächste Punkt beginnt dann ein neues Teilstück.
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

// Punkte nach Teilstück gruppieren: Liste von Teilstücken, jedes = Liste von {lat, lng}
function groupBySegment(points) {
    let segments = [];
    points.forEach(p => {
        if (!segments[p.seg]) segments[p.seg] = [];
        segments[p.seg].push({ lat: p.lat, lng: p.lng });
    });
    return segments.filter(Boolean);
}

// Zeichnet den laufenden Weg: Teilstücke blau, Lücken dazwischen grau gestrichelt
function drawTrack() {
    appState.track.clearLayers();
    let segments = groupBySegment(appState.trackPoints);
    segments.forEach((seg, i) => {
        if (i > 0) L.polyline([segments[i - 1][segments[i - 1].length - 1], seg[0]], { color: '#8a93a8', weight: 3, dashArray: '4 8' }).addTo(appState.track);
        L.polyline(seg, { color: '#3b7ddd', weight: 5, opacity: 0.9 }).addTo(appState.track);
    });
}

// Läuft jede Sekunde: Timer anzeigen, Unterbrüche erkennen, Auto-Stopp prüfen
function updateTimer() {
    let now = Date.now();
    if (appState.lastTick) noteGap(appState.lastTick, now);
    appState.lastTick = now;

    // Auto-Stopp: nach 25 Min am selben Ort warnen, nach 30 Min stoppen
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

// Schaltet die Leiste zwischen «Weg starten» und «Weg beenden» um
function setTrackUi(active) {
    $("#trackBar").toggleClass("active", active);
    $("#trackLabel").text(active ? "Weg beenden:" : "Weg starten:");
    $("#trackBtn").text(active ? "Stop" : "Los");
    $("#timer").toggleClass("hidden", !active);
    $("#discardBtn").toggleClass("hidden", !active); // Mülleimer nur während der Aufzeichnung
    if (!active) hideTrackHint();
}

// Hinweis «Bitte App & Bildschirm anlassen» für ms Millisekunden anzeigen
function showTrackHint(ms = 10000) {
    $("#trackHint").removeClass("hidden");
    clearTimeout(trackHintTimeout);
    trackHintTimeout = setTimeout(hideTrackHint, ms);
}

// Hinweis «Bitte App & Bildschirm anlassen» ausblenden
function hideTrackHint() {
    clearTimeout(trackHintTimeout);
    $("#trackHint").addClass("hidden");
}

// Verhindert, dass der Bildschirm während der Aufzeichnung ausgeht (falls der Browser das kann)
async function requestWakeLock() {
    if ("wakeLock" in navigator) {
        try {
            appState.wakeLock = await navigator.wakeLock.request("screen");
        } catch (e) {}
    }
}

// Bildschirm darf wieder ausgehen
function releaseWakeLock() {
    if (appState.wakeLock) {
        appState.wakeLock.release();
        appState.wakeLock = null;
    }
}


// ------- Weg im Browser sichern (falls die App geschlossen wird) -------

// Laufende Aufzeichnung inkl. gesammelter Meldungen im localStorage sichern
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

// Gesicherte Aufzeichnung löschen
function clearSavedTrack() {
    try {
        localStorage.removeItem(STORAGE_KEY);
    } catch (err) {}
}

// Beim Start: Gibt es eine unterbrochene Aufzeichnung, fragen, ob sie fortgesetzt
// oder verworfen werden soll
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
        flushTrackReports(null); // Meldungen ohne Weg speichern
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


// ------- Backend: Map Matching und Rückmeldung zum Umweg -------

// Ist das Flask-Backend in config.js eingeschaltet?
function backendEnabled() {
    return typeof BACKEND_CONFIG !== "undefined" && BACKEND_CONFIG.enabled;
}

// Map Matching im Backend anstossen (config.js → BACKEND_CONFIG).
// Das Backend matcht den Weg auf das OSM-Fussnetz, berechnet den kürzesten Weg
// und die Circuity Ratio und speichert alles in der Datenbank.
// Gibt ein Promise zurück: die Antwort des Backends, oder null, wenn das Backend aus ist.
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

// Text für die Rückmeldung an die Nutzerin / den Nutzer
function routeFeedbackText(res) {
    // 422 = Weg liess sich nicht aufs Netz matchen (zu kurz, zu wenige oder ungenaue GPS-Punkte)
    if (res && res.httpStatus === 422) return "Dein Weg war zu kurz oder das GPS zu ungenau, um den Umweg zu berechnen.";
    if (!res || res.status !== "ok") return "Der Umweg konnte leider nicht berechnet werden.";
    if (res.circuity_ratio === undefined) return "Kein Umweg berechnet (z. B. weil Start und Ziel am selben Ort liegen).";
    let walked = Math.round(res.matched_length_m), shortest = Math.round(res.shortest_length_m);
    if (res.detour_percent < 5) return "Du bist fast den kürzesten Weg gegangen (" + walked + " m, kürzester Weg " + shortest + " m).";
    return "Der kürzeste Weg wäre " + (walked - shortest) + " m kürzer gewesen (" + shortest + " m statt " + walked + " m, " + Math.round(res.detour_percent) + " % Umweg).";
}

// Zeigt das Ergebnis im Fenster «Weg beendet», falls es noch offen ist, sonst als Hinweis unten.
function showRouteFeedback(res, summary) {
    let text = routeFeedbackText(res);
    let dialogOpen = !$("#dialog").hasClass("hidden") && $("#dialogTitle").text() === "Weg beendet";
    if (dialogOpen) $("#dialogText").text(summary + "\n\n" + text);
    else showToast(text, 8000);
}


// ------- Start-Bildschirm / Profil -------

// Knöpfe verbinden, Profil aus dem Browser laden; ohne Profil den Start-Bildschirm zeigen
function initOnboarding() {
    $("#onboardingForm").on("submit", e => { e.preventDefault(); submitOnboarding(); });
    $("#closeOnboardingBtn").on("click", () => $("#onboarding").addClass("hidden"));
    $("#editProfileBtn").on("click", () => { setSheetOpen(false); openOnboarding(true); });
    appState.user = loadProfile();

    if (!appState.user) openOnboarding(false);
    else updateUsernameDisplay();
}

// Start-Bildschirm öffnen: neu (editMode = false) oder «Meine Angaben ändern» (true)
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

// Angaben prüfen, im Browser speichern und (nur beim ersten Mal) als User in die DB schreiben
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

// Username oben links auf der Karte anzeigen
function updateUsernameDisplay() {
    if (appState.user && appState.user.username) {
        $("#topUsername").html('<i class="fa-solid fa-user"></i> ' + escapeXml(appState.user.username)).removeClass("hidden");
    }
}

// Profil aus dem localStorage lesen (null, wenn keines da ist)
function loadProfile() {
    try {
        return JSON.parse(localStorage.getItem(PROFILE_KEY));
    } catch (e) {
        return null;
    }
}

// Profil im localStorage speichern
function saveProfile(user) {
    try {
        localStorage.setItem(PROFILE_KEY, JSON.stringify(user));
    } catch (e) {}
}


// ------- Panel «Anzeigeoptionen» -------

// Schalter, Info-Knopf und Auf-/Zuklappen (Tippen oder Wischen) verbinden
function initOptionsSheet() {
    $("#toggleReports").prop("checked", true);
    $("#toggleLocation").prop("checked", true);
    $("#togglePastTracks").prop("checked", false); // vergangene Wege standardmässig aus
    showLayer(appState.reports, true);
    showLayer(appState.markers, true);
    showLayer(appState.pastTracks, false);

    // Auf-/Zuklappen: Tippen auf den Kopf oder nach oben / unten wischen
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

    // Schalter für die Ebenen
    $("#toggleReports").on("change", function () { showLayer(appState.reports, this.checked); });
    $("#togglePastTracks").on("change", function () { showLayer(appState.pastTracks, this.checked); });
    $("#toggleLocation").on("change", function () { showLayer(appState.markers, this.checked); if (this.checked) drawMarkers(); });

    // Info-Knopf: Fenster «So funktioniert Safe Steps»
    $("#infoBtn").on("click", function () {
        setSheetOpen(false);
        $("#infoModal").removeClass("hidden");
    });

    $("#closeInfoBtn").on("click", function () {
        $("#infoModal").addClass("hidden");
    });
}

// Panel auf- oder zuklappen
function setSheetOpen(open) {
    $("#optionsSheet").toggleClass("open", open);
    $("#sheetHandle").attr("aria-expanded", open);
}

// Ebene auf der Karte ein- oder ausblenden
function showLayer(layer, visible) {
    visible ? map.addLayer(layer) : map.removeLayer(layer);
}


// ------- Dialog und Hinweise -------

// Eigenes Dialogfenster (statt alert/confirm).
// options: { title, text, ok, cancel } – ohne cancel nur ein Knopf.
// Gibt ein Promise zurück: true bei OK, false bei Abbrechen.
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

// Kurzer Hinweis unten auf der Karte, verschwindet nach ms Millisekunden (Standard 4 s)
function showToast(text, ms) {
    $("#toast").text(text).addClass("visible");
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => $("#toast").removeClass("visible"), ms || 4000);
}
