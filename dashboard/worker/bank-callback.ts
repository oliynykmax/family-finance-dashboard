export const bankCallback = () =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bank authorization</title>` +
      `<body style="font:16px system-ui;max-width:40rem;margin:10vh auto;padding:0 1rem;color-scheme:light dark"><h1 style="font-size:1.4rem">Bank authorization returned</h1>` +
      `<p>Copy this page's address into the waiting <code>bun run bank connect</code> prompt. Do not share it with anyone else. Close this tab after the command confirms the session.</p>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
      },
    },
  );
