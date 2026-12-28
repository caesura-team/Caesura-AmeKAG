Texture2D s_texture : register(t0);
SamplerState s_textureSampler : register(s0);
cbuffer ColorParams : register(b0) { float4 u_color; };
struct GlyphFragment {
    float4 position : SV_POSITION;
    float2 localUV : TEXCOORD0;
    nointerpolation float2 origin : TEXCOORD1;
};
float4 main(GlyphFragment input) : SV_TARGET {
    // Resolve the 1/256-texel filter phase before adding the atlas offset.
    // The origin and the rounded phase are exact on the power-of-two atlas.
    uint width, height;
    s_texture.GetDimensions(width, height);
    float2 grid = float2(width, height) * 256.0;
    float2 uv = input.origin + round(input.localUV * grid) / grid;
    return s_texture.SampleLevel(s_textureSampler, uv, 0.0) * u_color;
}
