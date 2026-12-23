// d3 and Leaflet load as globals from their CDNs the first time a chart or the map draws. These are the parts the
// charts use.

export interface BandScale {
  (value: string): number;
  bandwidth(): number;
  step(): number;
  domain(values: ReadonlyArray<string>): BandScale;
  range(range: readonly [number, number]): BandScale;
  padding(padding: number): BandScale;
  paddingInner(padding: number): BandScale;
  paddingOuter(padding: number): BandScale;
}

export interface LinearScale {
  (value: number): number;
  domain(): [number, number];
  domain(values: readonly [number, number]): LinearScale;
  range(range: readonly [number, number]): LinearScale;
  nice(): LinearScale;
  ticks(count: number): Array<number>;
}

export interface D3 {
  rollups<T, V, K>(values: Iterable<T>, reduce: (group: Array<T>) => V, key: (value: T) => K): Array<[K, V]>;
  rollup<T, V, K>(values: Iterable<T>, reduce: (group: Array<T>) => V, key: (value: T) => K): Map<K, V>;
  groups<T, K>(values: Iterable<T>, key: (value: T) => K): Array<[K, Array<T>]>;
  sum<T>(values: Iterable<T>, value: (datum: T) => number): number;
  max<T>(values: Iterable<T>, value: (datum: T) => number): number | undefined;
  mean<T>(values: Iterable<T>, value: (datum: T) => number): number | undefined;
  scaleBand(): BandScale;
  scaleLinear(): LinearScale;
}

export interface LatLngBounds {
  readonly _bounds: unknown;
}

export interface LeafletEvent {
  readonly originalEvent: MouseEvent;
  readonly layer: MarkerLike & ClusterLike;
}

export interface MarkerLike {
  readonly options: { readonly place: Place };
}

export interface ClusterLike {
  getAllChildMarkers(): Array<MarkerLike>;
}

export interface Place {
  readonly spend: number;
  readonly n: number;
  readonly cats: Map<string, number>;
  readonly brand: string;
  readonly city: string;
  readonly top: string;
  readonly approx: boolean;
}

export interface LeafletMap {
  on(events: string, handler: () => void): LeafletMap;
  invalidateSize(): LeafletMap;
  fitBounds(bounds: LatLngBounds, options: { padding: [number, number]; maxZoom: number }): LeafletMap;
  readonly scrollWheelZoom: { enable(): void; disable(): void };
}

export interface TileLayer {
  addTo(map: LeafletMap): TileLayer;
  setUrl(url: string): TileLayer;
}

export interface ClusterGroup {
  addTo(map: LeafletMap): ClusterGroup;
  on(events: string, handler: (event: LeafletEvent) => void): ClusterGroup;
  clearLayers(): ClusterGroup;
  addLayers(markers: ReadonlyArray<unknown>): ClusterGroup;
}

export interface Leaflet {
  map(node: HTMLElement, options: { scrollWheelZoom: boolean; zoomSnap: number; maxZoom: number; trackResize: boolean }): LeafletMap;
  tileLayer(url: string, options: { maxZoom: number; attribution: string }): TileLayer;
  markerClusterGroup(options: {
    maxClusterRadius: (zoom: number) => number;
    showCoverageOnHover: boolean;
    spiderfyOnMaxZoom: boolean;
    disableClusteringAtZoom: number;
    iconCreateFunction: (cluster: ClusterLike) => unknown;
  }): ClusterGroup;
  divIcon(options: { html: HTMLElement; className: string; iconSize: [number, number] }): unknown;
  marker(at: [number, number], options: { icon: unknown; place: Place; keyboard: boolean }): unknown;
  latLngBounds(points: ReadonlyArray<[number, number]>): LatLngBounds;
}

export const D3_SCRIPT = "/vendor/d3.js";
const LEAFLET_SCRIPT = "/vendor/leaflet.js";
const CLUSTER_SCRIPT = "/vendor/leaflet.markercluster.js";
const LEAFLET_STYLES = ["/vendor/leaflet.css", "/vendor/MarkerCluster.css"];
// Adds a script or stylesheet to the page and settles once it has loaded or failed. A library that fails to load
// leaves its global unset, which the map reports on the page.
const added = (node: HTMLScriptElement | HTMLLinkElement, place: (node: Node) => void) =>
  new Promise<void>((done) => {
    node.onload = node.onerror = () => done();
    place(node);
  });
// src/app.html starts the opened page's libraries before the app runs.
const started = (globalThis as { readonly chartLibs?: Readonly<Record<string, Promise<void>>> }).chartLibs ?? {};
const script = (src: string) =>
  started[src] ?? added(Object.assign(document.createElement("script"), { src }), (node) => document.head.append(node));
// Before the page's own styles, so those still override Leaflet's.
const sheet = (href: string) =>
  added(Object.assign(document.createElement("link"), { rel: "stylesheet", href }), (node) => {
    const own = document.head.querySelector("style");
    if (own) own.before(node);
    else document.head.append(node);
  });

const globals = globalThis as unknown as { readonly d3: D3; readonly L?: Leaflet };
/** d3, once `loadD3` has settled. */
export let d3: D3 = globals.d3;
export const leaflet = (): Leaflet | undefined => globals.L;

// A library's loader: a promise while it loads, nothing once it has, so a chart can draw at once.
const library = (load: () => Promise<void>) => {
  let loading: Promise<void> | undefined;
  let loaded = false;
  return (): Promise<void> | undefined =>
    loaded
      ? undefined
      : (loading ??= load().then(() => {
          loaded = true;
        }));
};

/** Loads d3 for the charts, once. */
export const loadD3 = library(() =>
  script(D3_SCRIPT).then(() => {
    d3 = globals.d3;
  }),
);

/** Loads d3, Leaflet, its marker clusters and their styles for the map, once. */
export const loadMap = library(() =>
  Promise.all([loadD3(), script(LEAFLET_SCRIPT).then(() => script(CLUSTER_SCRIPT)), ...LEAFLET_STYLES.map(sheet)]).then(() => {}),
);
