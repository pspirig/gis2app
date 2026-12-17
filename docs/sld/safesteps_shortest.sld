<?xml version="1.0" encoding="UTF-8"?>
<!--
=====================================================================
safesteps_shortest.sld – GeoServer style: shortest path (shortest_path): wide orange dashed line

Used by the window «Dein Weg im Vergleich» (result map after «Stop»),
see openRouteModal in frontend/js/app.js and WMS_CONFIG in config.js.
Upload in the GeoServer: «Styles» → «Add a new style», workspace
GTA26_project, name safesteps_shortest.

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
    <Name>safesteps_shortest</Name>
    <UserStyle>
      <Title>Safe Steps – shortest path (shortest_path): wide orange dashed line</Title>
      <FeatureTypeStyle>
        <Rule>
          <LineSymbolizer>
            <Stroke>
              <CssParameter name="stroke">#e8833a</CssParameter>
              <CssParameter name="stroke-width">6</CssParameter>
              <CssParameter name="stroke-dasharray">12 8</CssParameter>
              <CssParameter name="stroke-linecap">butt</CssParameter>  <!-- round caps would close the gaps -->
              <CssParameter name="stroke-linejoin">round</CssParameter>
            </Stroke>
          </LineSymbolizer>
        </Rule>
      </FeatureTypeStyle>
    </UserStyle>
  </NamedLayer>
</StyledLayerDescriptor>
