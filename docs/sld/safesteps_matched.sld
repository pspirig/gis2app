<?xml version="1.0" encoding="UTF-8"?>
<!--
=====================================================================
safesteps_matched.sld – GeoServer style: map-matched track (matched_track): blue line

Used by the window «Dein Weg im Vergleich» (result map after «Stop»),
see openRouteModal in frontend/js/app.js and WMS_CONFIG in config.js.
Upload in the GeoServer: «Styles» → «Add a new style», workspace
GTA26_project, name safesteps_matched.

The three styles are drawn on top of each other (shortest path at the
bottom, recorded track on top). The widths are staggered so that the
lines below stay visible where they overlap.
The legend in style.css (.legend-line) uses the same colours.
=====================================================================
-->
<StyledLayerDescriptor version="1.0.0"
    xmlns="http://www.opengis.net/sld"
    xmlns:ogc="http://www.opengis.net/ogc"
    xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
    xsi:schemaLocation="http://www.opengis.net/sld http://schemas.opengis.net/sld/1.0.0/StyledLayerDescriptor.xsd">
  <NamedLayer>
    <Name>safesteps_matched</Name>
    <UserStyle>
      <Title>Safe Steps – map-matched track (matched_track): blue line</Title>
      <FeatureTypeStyle>
        <Rule>
          <LineSymbolizer>
            <Stroke>
              <CssParameter name="stroke">#3b7ddd</CssParameter>
              <CssParameter name="stroke-width">4</CssParameter>
              <CssParameter name="stroke-linecap">round</CssParameter>
              <CssParameter name="stroke-linejoin">round</CssParameter>
            </Stroke>
          </LineSymbolizer>
        </Rule>
      </FeatureTypeStyle>
    </UserStyle>
  </NamedLayer>
</StyledLayerDescriptor>
