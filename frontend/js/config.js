// =====================================================================
// config.js – Einstellungen der App
//
// Hier stehen alle Adressen und Schalter, die man ändern muss, wenn sich
// GeoServer oder Backend ändern. Sonst muss in keiner anderen Datei etwas
// angepasst werden. Wird vor wfs.js und app.js geladen (siehe index.html).
//
// Inhalt:
//   WFS_CONFIG      GeoServer (WFS-T): Speichern und Laden von Meldungen, Wegen, Usern
//   BACKEND_CONFIG  Flask-Backend: Map Matching und kürzester Weg nach «Stop»
// =====================================================================


// ------- GeoServer / WFS-T (Speichern in der Datenbank) -------
//
// Solange der GeoServer nicht bereit ist: enabled = false lassen.
// Dann werden Meldungen, Wege und Angaben nur im Browser zwischengespeichert
// (Platzhalter-Modus, siehe wfs.js).
//
// Sobald der GeoServer bereit ist:
//   1. url, workspace und namespaceUri anpassen (stehen im GeoServer unter «Workspaces»)
//   2. Layer-Namen prüfen
//   3. enabled = true setzen

const WFS_CONFIG = {
    enabled: true,

    // WFS-Adresse des GeoServers (enthält den Workspace-Namen)
    url: "https://baug-ikg-gis-01.ethz.ch:8443/geoserver/GTA26_project/wfs",

    // Name und Namespace-URI des Workspace im GeoServer
    workspace: "GTA26_project",
    namespaceUri: "https://www.gis.ethz.ch/GTA26_project",

    // Name der Layer im GeoServer (entspricht meist dem Tabellennamen)
    layers: {
        user: "user",
        report: "unsafe_point",
        track: "actual_track",
        matchedTrack: "matched_track"  // wird vom Backend befüllt, nur zum Anzeigen
    },

    // Koordinatensystem der Geometrien, die wir schicken (Länge/Breite vom GPS)
    srsName: "http://www.opengis.net/gml/srs/epsg.xml#4326"
};


// ------- Flask-Backend (Analyse) -------
//
// Nach «Stop» schickt die App die track_id an das Backend. Dieses matcht den Weg
// auf das OSM-Fussnetz und speichert ihn in der Tabelle matched_track.
//
// Solange das Backend nicht läuft: enabled = false lassen.
// Hinweis: Läuft die App über https, muss auch das Backend über https erreichbar
// sein, sonst blockiert der Browser die Anfrage.

const BACKEND_CONFIG = {
    enabled: true,
    url: "https://gta-project.ethz.ch/group1/api"
};
