import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@client/analytics', () => ({ analytics: { track: vi.fn() } }));

import { downloadSingle } from '@client/utils/download';

describe('downloadSingle file extension', () => {
  let names: string[];

  beforeEach(() => {
    names = [];
    URL.createObjectURL = vi.fn(() => 'blob:mock');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      names.push(this.download);
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const type = url.startsWith('data:image/svg+xml') ? 'image/svg+xml' : 'image/png';
        return new Response('x', { headers: { 'content-type': type } });
      })
    );
  });

  it('keeps vector output as .svg', async () => {
    await downloadSingle('data:image/svg+xml;base64,PHN2Zy8+', 'logo.png', 'vectorize');
    expect(names[0]).toMatch(/_vectorize_logo\.svg$/);
  });

  it('keeps raster output as .png', async () => {
    await downloadSingle('data:image/png;base64,AAAA', 'photo.jpg', 'ultra');
    expect(names[0]).toMatch(/_ultra_photo\.png$/);
  });
});
