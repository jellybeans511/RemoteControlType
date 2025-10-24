export type Impl = "pure" | "old-skyway" | "new-skyway";

const env = (k: string, d: string) =>
  typeof process !== "undefined" && (process as any).env?.[k]
    ? String((process as any).env[k])
    : d;

export const impl: Impl = env("WEBRTC_IMPL", "pure") as Impl;

export type Policy = {
  useGcc: "always" | "auto" | "never";
  useOnnx: "always" | "auto" | "never";
  useSteerComp: "always" | "auto" | "never";
};

export const policy: Policy = {
  useGcc: "auto",
  useOnnx: "auto",
  useSteerComp: "auto",
};

