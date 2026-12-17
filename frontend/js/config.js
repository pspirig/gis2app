// =====================================================================
// config.js – Settings of the app
//
// Contains all addresses and switches that need to be changed when the
// GeoServer or the backend changes. Nothing has to be adjusted in any
// other file. Loaded before wfs.js and app.js (see index.html).
//
// Contents:
//   WFS_CONFIG      GeoServer (WFS-T): saving and loading reports, tracks, users
//   BACKEND_CONFIG  Flask backend: map matching and shortest path after «Stop»
// =====================================================================


// ------- GeoServer / WFS-T (saving to the database) -------
//
// As long as the GeoServer is not ready: leave enabled = false.
// Reports, tracks and user details are then only stored in the browser
// (placeholder mode, see wfs.js).
//
// As soon as the GeoServer is ready:
//   1. Adjust url, workspace and namespaceUri (listed in the GeoServer under «Workspaces»)
//   2. Check the layer names
//   3. Set enabled = true

const WFS_CONFIG = {
    enabled: true,

    // WFS address of the GeoServer (contains the workspace name)
    url: "https://baug-ikg-gis-01.ethz.ch:8443/geoserver/GTA26_project/wfs",

    // Name and namespace URI of the workspace in the GeoServer
    workspace: "GTA26_project",
    namespaceUri: "https://www.gis.ethz.ch/GTA26_project",

    // Names of the layers in the GeoServer (usually the same as the table names)
    layers: {
        user: "user",
        report: "unsafe_point",
        track: "actual_track",
        matchedTrack: "matched_track"  // filled by the backend, only for display
    },

    // Coordinate system of the geometries we send (longitude/latitude from GPS)
    srsName: "http://www.opengis.net/gml/srs/epsg.xml#4326"
};


// ------- Flask backend (analysis) -------
//
// After «Stop», the app sends the track_id to the backend. The backend matches
// the track to the OSM footpath network and stores it in the table matched_track.
//
// As long as the backend is not running: leave enabled = false.
// Note: if the app runs over https, the backend must also be reachable over
// https, otherwise the browser blocks the request.

const BACKEND_CONFIG = {
    enabled: true,
    url: "https://gta-project.ethz.ch/group1/api"
};
