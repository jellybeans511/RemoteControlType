import { createOfferFlow } from "./app/offer";

(async () => {
  const offer = await createOfferFlow();
  // eslint-disable-next-line no-undef
  const impl = (typeof process !== "undefined" && (process as any).env?.WEBRTC_IMPL) || "pure";
  console.log(`[${impl}] Offer Created:`, offer);
})();

