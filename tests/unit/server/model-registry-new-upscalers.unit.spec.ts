import { describe, it, expect, beforeEach } from 'vitest';
import { ModelRegistry } from '@server/services/model-registry';

describe('Model Registry: New Upscalers', () => {
  let registry: ModelRegistry;

  beforeEach(() => {
    registry = ModelRegistry.getInstance();
    registry.reset();
  });

  describe('clarity-pro-upscaler', () => {
    it('registers with correct metadata', () => {
      const model = registry.getModel('clarity-pro-upscaler');
      expect(model).not.toBeNull();
      expect(model!.id).toBe('clarity-pro-upscaler');
      expect(model!.displayName).toBe('Clarity Pro');
      expect(model!.provider).toBe('replicate');
      expect(model!.capabilities).toContain('upscale');
      expect(model!.capabilities).toContain('enhance');
      expect(model!.capabilities).toContain('face-restoration');
      expect(model!.supportedScales).toContain(2);
      expect(model!.supportedScales).toContain(4);
      expect(model!.supportedScales).toContain(8);
      expect(model!.supportedScales).not.toContain(16);
      expect(model!.tierRestriction).toBe('hobby');
    });

    it('uses the correct default version', () => {
      const model = registry.getModel('clarity-pro-upscaler');
      expect(model!.modelVersion).toBe(
        'philz1337x/clarity-pro-upscaler:8e33eb474936d75d3ceaa787f3e66f5ba16f35db0853a7697a4ca4e5fc14b6cd'
      );
    });
  });

  describe('recraft-crisp-upscale', () => {
    it('registers as fixed-scale image-only model', () => {
      const model = registry.getModel('recraft-crisp-upscale');
      expect(model).not.toBeNull();
      expect(model!.id).toBe('recraft-crisp-upscale');
      expect(model!.displayName).toBe('Crisp Upscale');
      expect(model!.provider).toBe('replicate');
      expect(model!.capabilities).toContain('enhance');
      expect(model!.capabilities).toContain('4k-output');
      expect(model!.supportedScales).toHaveLength(0);
      expect(model!.tierRestriction).toBe('hobby');
    });

    it('uses the correct default version', () => {
      const model = registry.getModel('recraft-crisp-upscale');
      expect(model!.modelVersion).toBe(
        'recraft-ai/recraft-crisp-upscale:2177c1e3a177f5a76c632e467c32b413e424c23d84e43f7b036a965e305f6557'
      );
    });
  });

  describe('nano-banana-2', () => {
    it('registers as distinct model from nano-banana-pro', () => {
      const model = registry.getModel('nano-banana-2');
      expect(model).not.toBeNull();
      expect(model!.id).toBe('nano-banana-2');
      expect(model!.displayName).toBe('Nano Banana 2.1');
      expect(model!.provider).toBe('replicate');
      expect(model!.capabilities).toContain('upscale');
      expect(model!.capabilities).toContain('enhance');
      expect(model!.supportedScales).toContain(2);
      expect(model!.supportedScales).toContain(4);
      expect(model!.tierRestriction).toBe('hobby');
    });

    it('maps to google/nano-banana-2.1 version', () => {
      const model = registry.getModel('nano-banana-2');
      expect(model!.modelVersion).toBe('google/nano-banana-2.1');
    });

    it('runs the seedream tiers on bytedance/seedream-5-lite', () => {
      expect(registry.getModel('seedream')!.modelVersion).toBe('bytedance/seedream-5-lite');
    });

    it('runs the ultra tier (nano-banana-pro) on google/nano-banana-3', () => {
      expect(registry.getModel('nano-banana-pro')!.modelVersion).toBe('google/nano-banana-3');
    });

    it('is a different model from nano-banana-pro', () => {
      const nb2 = registry.getModel('nano-banana-2');
      const nbp = registry.getModel('nano-banana-pro');
      expect(nb2).not.toBeNull();
      expect(nbp).not.toBeNull();
      expect(nb2!.id).not.toBe(nbp!.id);
      expect(nb2!.modelVersion).not.toBe(nbp!.modelVersion);
    });
  });
});
