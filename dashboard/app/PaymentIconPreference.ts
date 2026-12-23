export const PAYMENT_ICON_PACK_KEY = "ff-payment-icons";
export const THEME_TAP_WINDOW_MS = 1400;

export const paymentIconPack = (stored: string | null): "classic" | "material" => (stored === "material" ? "material" : "classic");

export const countThemeTap = (
  recent: readonly number[],
  now: number,
): { readonly recent: readonly number[]; readonly switchPack: boolean } => {
  const withinWindow = recent.filter((time) => now >= time && now - time <= THEME_TAP_WINDOW_MS);
  if (withinWindow.length === 3) return { recent: [], switchPack: true };
  return { recent: [...withinWindow, now], switchPack: false };
};
