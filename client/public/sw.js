// Network-only navigation. No API interception, cached HTML, user data or offline writes.
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || request.mode !== "navigate") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || /^\/(api|manus-storage)(\/|$)/.test(url.pathname)) return;
  event.respondWith(
    fetch(request).catch(() => {
      const html = `<!doctype html>
      <html lang="ar" dir="rtl"><meta charset="UTF-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <title>وَرْدِيَة | SAM</title>
      <style>
        body{margin:0;min-height:100svh;display:grid;place-items:center;background:linear-gradient(140deg,#e3e5e6,#fff1ad);font:16px/1.7 system-ui;color:#272727}
        main{margin:16px;background:white;text-align:center;border-radius:24px;padding:24px}
        a{display:inline-block;padding:10px 18px;background:#f9da6a;color:inherit;border-radius:24px;text-decoration:none}
      </style>
      <main><h1>وَرْدِيَة</h1>
        <p>تعذّر الاتصال. تحقق من الإنترنت ثم أعد المحاولة.</p>
        <p lang="en" dir="ltr">Check your internet connection and try again.</p>
        <p lang="ur">انٹرنیٹ کنکشن چیک کریں اور دوبارہ کوشش کریں۔</p>
        <a href="">إعادة المحاولة · Retry · دوبارہ کوشش کریں</a>
      </main></html>`;
      return new Response(html, {
        status: 503,
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
      });
    }),
  );
});
