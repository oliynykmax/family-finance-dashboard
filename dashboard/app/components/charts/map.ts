// The spending map: a Leaflet map with a circle per shop, clustered into cities when zoomed out.
import { categoryColor } from "#domain/categories.ts";
import { emojis, formatAmounts } from "#domain/format.ts";
import { categoryHref } from "../../routes.ts";
import { groupOf, groupsBy, type Group, scoped, sum } from "../stats/data.ts";
import type { ChartInput, Go } from "./charts.ts";
import { css, el, hideTip, privateMode, showTip } from "./draw.ts";
import { d3, type Leaflet, leaflet, type Place } from "./libs.ts";

const tileUrl = (dark: boolean) =>
  `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_${dark ? "Dark" : "Light"}_Gray_Base/MapServer/tile/{z}/{y}/{x}`;
const pinSize = (v: number) => Math.round(Math.max(16, Math.min(130, 8 + Math.sqrt(Math.max(v, 0)) * 0.9)));

// WCAG relative luminance of a hex colour, and the ink for the amount on a pin: white where that clears 4.5:1 on
// every segment, near-black where it clears that instead; a mixed pin that allows neither falls back to its largest
// segment's ink, the text shadow carrying the other segments.
const lum = (hex: string) => {
  const c = (at: number) => {
    const v = parseInt(hex.slice(at, at + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * c(1) + 0.7152 * c(3) + 0.0722 * c(5);
};
const clears = (ink: string, on: string) => {
  const [hi, lo] = [lum(ink), lum(on)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05) >= 4.5;
};
const pinInk = (fills: ReadonlyArray<string>) => {
  for (const ink of ["#ffffff", "#000000"]) if (fills.every((f) => clears(ink, f))) return ink;
  return clears("#ffffff", fills[0]) ? "#ffffff" : "#000000";
};

function pinIcon(
  L: Leaflet,
  parts: ReadonlyArray<[Group, number]>,
  total: number,
  cls: string,
  short: ReturnType<typeof formatAmounts>["short"],
) {
  const d = pinSize(total),
    pin = el("div", "pin " + cls);
  let at = 0;
  const fills = parts.map(([g]) => css("--g" + g.slot));
  const stops = parts.map(([, v], i) => {
    const a = at,
      b = (at += (v / total) * 360);
    return `${fills[i]} ${a}deg ${b}deg`;
  });
  pin.style.background = stops.length > 1 ? `conic-gradient(${stops.join(",")})` : fills[0];
  pin.style.color = pinInk(fills);
  if (d >= 34) pin.append(el("span", "am-r", short(total)), el("span", "am-m", emojis(total)));
  return L.divIcon({ html: pin, className: "", iconSize: [d, d] });
}

// The map section's legend reads this before the map library has loaded, so it needs no d3.
export function groupParts(byCat: Map<string, number>): Array<[Group, number]> {
  const by = groupsBy(byCat, ([c]) => groupOf(c)).map(([g, v]): [Group, number] => [g, v.reduce((a, [, x]) => a + x, 0)]);
  return by.filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
}

// The places of the selection's spending that have a map location, keyed "brand|city". The page's map section
// lists them before the map library has loaded, so this needs no d3.
export function placesOf(input: ChartInput) {
  const located = scoped(input).filter((t) => t.flow === "expense" && t.loc);
  const places = groupsBy(located, (t) => t.loc).map(
    ([loc, v]) =>
      [
        loc,
        {
          spend: -sum(v),
          n: v.length,
          cats: new Map(groupsBy(v, (t) => t.category).map(([category, w]) => [category, -sum(w)])),
          brand: v[0].brand,
        },
      ] as const,
  );
  return { located, places };
}

// Draws the map into `box` and returns the function that redraws it for a new selection.
export function spendMap(box: HTMLElement, dark: boolean, go: Go) {
  const L = leaflet();
  if (!L) {
    box.textContent = "The map library did not load.";
    return { draw: () => {} };
  }
  let sig = "",
    input: ChartInput | undefined;
  // Pins draw both readings; private mode picks with CSS. Tooltips read the mode when they open.
  const short = formatAmounts(false).short;
  // The map stays with its kept page, out of the document while another page shows, where Leaflet would measure a
  // resize as size 0. The chart's host tells it of resizes instead, only while it shows.
  const map = L.map(box, { scrollWheelZoom: false, zoomSnap: 0.5, maxZoom: 16, trackResize: false });
  const tiles = L.tileLayer(tileUrl(dark), {
    maxZoom: 16,
    attribution: "Tiles &copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors",
  }).addTo(map);
  map.on("click focus", () => map.scrollWheelZoom.enable());
  map.on("mouseout blur", () => map.scrollWheelZoom.disable());
  const pins = L.markerClusterGroup({
    maxClusterRadius: (z) => (z < 10 ? 150 : 70),
    showCoverageOnHover: false,
    spiderfyOnMaxZoom: true,
    disableClusteringAtZoom: 16,
    iconCreateFunction: (c) => {
      const ms = c.getAllChildMarkers(),
        cats = new Map<string, number>();
      for (const m of ms) for (const [k, v] of m.options.place.cats) cats.set(k, (cats.get(k) || 0) + v);
      return pinIcon(
        L,
        groupParts(cats),
        d3.sum(ms, (m) => m.options.place.spend),
        "cluster",
        short,
      );
    },
  }).addTo(map);
  pins.on("clustermouseover", (e) => {
    const { eur } = formatAmounts(privateMode());
    const ms = e.layer.getAllChildMarkers(),
      cities = d3
        .rollups(
          ms,
          (v) => d3.sum(v, (m) => m.options.place.spend),
          (m) => m.options.place.city,
        )
        .sort((a, b) => b[1] - a[1]);
    showTip(
      e.originalEvent,
      `${eur(d3.sum(cities, (c) => c[1]))} at ${ms.length} places`,
      cities
        .slice(0, 6)
        .map(([c, v]) => ({ label: c, value: eur(v) }))
        .concat(cities.length > 6 ? [{ label: `${cities.length - 6} more cities`, value: "" }] : []),
    );
  });
  pins.on("clustermouseout mouseout", hideTip);
  pins.on("mouseover", (e) => {
    const { eur } = formatAmounts(privateMode());
    const p = e.layer.options.place,
      theme = input?.theme ?? "light";
    showTip(e.originalEvent, p.brand, [
      { label: p.city + (p.approx ? " · location approximate" : ""), value: eur(p.spend) },
      { label: "Payments", value: String(p.n) },
      ...[...p.cats].sort((a, b) => b[1] - a[1]).map(([c, v]) => ({ label: c, value: eur(v), color: categoryColor(c, theme) })),
    ]);
  });
  pins.on("click", (e) => {
    const p = e.layer.options.place;
    hideTip();
    go(categoryHref(p.top, input?.period ?? "all", p.brand));
  });

  const draw = (next: ChartInput) => {
    input = next;
    const points = next.data.model.points;
    const { places } = placesOf(next);
    tiles.setUrl(tileUrl(next.theme === "dark"));
    pins.clearLayers();
    pins.addLayers(
      places
        .filter(([, p]) => p.spend > 0)
        .map(([k, p]) => {
          const pt = points[k],
            city = k.split("|").pop()!;
          let { lat, lon } = pt;
          if (pt.approx) {
            const a = d3.sum([...k], (ch) => ch.charCodeAt(0)) * 2.399;
            lat += Math.sin(a) * 0.006;
            lon += Math.cos(a) * 0.012;
          }
          const top = [...p.cats].sort((a, b) => b[1] - a[1])[0][0];
          const place: Place = { ...p, city, top, approx: pt.approx };
          return L.marker([lat, lon], {
            icon: pinIcon(L, groupParts(p.cats), p.spend, pt.approx ? "approx" : "", short),
            place,
            keyboard: false,
          });
        }),
    );
    map.invalidateSize();
    const nextSig = places.map(([k]) => k).join();
    if (nextSig !== sig && places.length) {
      sig = nextSig;
      // open on the cities that hold real spending, so one trip abroad does not zoom the map out to all of Europe
      const total = d3.sum(places, ([, p]) => p.spend),
        byCity = d3.rollup(
          places,
          (v) => d3.sum(v, ([, p]) => p.spend),
          ([k]) => k.split("|").pop()!,
        );
      const main = places.filter(([k]) => byCity.get(k.split("|").pop()!)! >= total * 0.05);
      map.fitBounds(L.latLngBounds(main.map(([k]) => [points[k].lat, points[k].lon])), { padding: [30, 30], maxZoom: 12 });
    }
  };
  return { draw, resized: () => map.invalidateSize() };
}
