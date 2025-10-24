import { makeWebRTC } from "../adapters";
import { policy } from "../config/flags";

const decide = (p: "always" | "auto" | "never", available: boolean): boolean =>
  p === "always" ? true : p === "never" ? false : available ? true : false;

export const createOfferFlow = async () => {
  const rtc = makeWebRTC();
  const peer = await rtc.createPeer();

  const ch = await peer.createDataChannel("control");
  ch.send("hello");

  const useGcc = decide(policy.useGcc, rtc.caps.supportsGCC);
  const useOnnx = decide(policy.useOnnx, rtc.caps.supportsOnnx);
  const useSteer = decide(policy.useSteerComp, rtc.caps.supportsSteerComp);

  if (useGcc) rtc.feat.selectGcc?.("balanced");
  const processed = useOnnx
    ? await rtc.feat.inferenceOnnx?.(new Float32Array())
    : undefined;
  const steer = useSteer ? rtc.feat.compensateSteer?.(1.0) : undefined;

  const sdp = await peer.createOffer();
  return { sdp, useGcc, useOnnx, useSteer, processed, steer };
};

