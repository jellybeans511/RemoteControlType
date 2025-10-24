export type FeatureCaps = {
  supportsGCC: boolean;
  supportsOnnx: boolean;
  supportsSteerComp: boolean;
};

export type FeatureHooks = {
  selectGcc?: (preset: "conservative" | "balanced" | "aggressive") => void;
  inferenceOnnx?: (input: Float32Array) => Promise<Float32Array>;
  compensateSteer?: (raw: number) => number;
};

