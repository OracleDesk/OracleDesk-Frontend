"use client";

/**
 * Posts the active locale to the controlling service worker so push
 * notifications can be built in the user's language. The SW persists the
 * locale in its cache under `/__oracledesk/locale`.
 */
export function postLocaleToServiceWorker(locale: string): void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  const send = () => {
    navigator.serviceWorker.controller?.postMessage({ type: "SET_LOCALE", locale });
  };
  send();
  navigator.serviceWorker.addEventListener("controllerchange", send, { once: true });
}
