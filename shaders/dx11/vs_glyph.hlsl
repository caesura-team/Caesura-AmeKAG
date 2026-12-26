// Keep the glyph's location in the demand-loaded atlas out of interpolation.
struct GlyphVertex {
    float2 position : POSITION;
    float4 uv : TEXCOORD0;
};
struct GlyphFragment {
    float4 position : SV_POSITION;
    float2 localUV : TEXCOORD0;
    nointerpolation float2 origin : TEXCOORD1;
};
GlyphFragment main(GlyphVertex input) {
    GlyphFragment output;
    output.position = float4(input.position, 0.0, 1.0);
    output.localUV = input.uv.xy;
    output.origin = input.uv.zw;
    return output;
}
