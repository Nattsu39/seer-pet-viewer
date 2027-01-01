import { describe, expect, it } from "vitest";
import { supportsHighPrecisionFragmentShader } from "./swf-shader.js";

function createGl(highFloatPrecision: number): WebGLRenderingContext {
  return {
    FRAGMENT_SHADER: 0x8b30,
    HIGH_FLOAT: 0x8df2,
    getShaderPrecisionFormat: () => ({
      precision: highFloatPrecision,
      rangeMin: 0,
      rangeMax: 0,
    }),
  } as unknown as WebGLRenderingContext;
}

describe("supportsHighPrecisionFragmentShader", () => {
  it("returns true when fragment highp is available", () => {
    expect(supportsHighPrecisionFragmentShader(createGl(23))).toBe(true);
  });

  it("returns false when fragment highp is unavailable", () => {
    expect(supportsHighPrecisionFragmentShader(createGl(0))).toBe(false);
  });

  it("returns false when getShaderPrecisionFormat is missing", () => {
    expect(
      supportsHighPrecisionFragmentShader({} as WebGLRenderingContext),
    ).toBe(false);
  });
});
