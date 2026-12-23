import { join } from "node:path";
import { root } from "./static.ts";
// Only these lockfile-pinned assets can enter the browser's executable context.
const names = {
  "d3.js": "d3/dist/d3.min.js",
  "leaflet.js": "leaflet/dist/leaflet.js",
  "leaflet.css": "leaflet/dist/leaflet.css",
  "leaflet.markercluster.js": "leaflet.markercluster/dist/leaflet.markercluster.js",
  "MarkerCluster.css": "leaflet.markercluster/dist/MarkerCluster.css",
  "images/layers.png": "leaflet/dist/images/layers.png",
  "images/layers-2x.png": "leaflet/dist/images/layers-2x.png",
  "images/marker-icon.png": "leaflet/dist/images/marker-icon.png",
  "images/marker-icon-2x.png": "leaflet/dist/images/marker-icon-2x.png",
  "images/marker-shadow.png": "leaflet/dist/images/marker-shadow.png",
  "schibsted.woff2": "@fontsource-variable/schibsted-grotesk/files/schibsted-grotesk-latin-wght-normal.woff2",
  "jetbrains.woff2": "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2",
  "d3-LICENSE.txt": "d3/LICENSE",
  "leaflet-LICENSE.txt": "leaflet/LICENSE",
  "leaflet.markercluster-LICENSE.txt": "leaflet.markercluster/MIT-LICENCE.txt",
  "schibsted-LICENSE.txt": "@fontsource-variable/schibsted-grotesk/LICENSE",
  "jetbrains-LICENSE.txt": "@fontsource-variable/jetbrains-mono/LICENSE",
} as const;
export const vendorFiles = new Map(Object.entries(names).map(([name, path]) => [name, join(root, "dashboard/node_modules", path)]));
