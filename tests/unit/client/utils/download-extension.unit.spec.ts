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
    // Production CSP connect-src blocks fetch() of data: URLs ("Fetch API cannot load data:").
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.startsWith('data:')) throw new TypeError('Failed to fetch');
        return new Response('x', { headers: { 'content-type': 'image/png' } });
      })
    );
  });

  it('keeps vector output as .svg', async () => {
    await downloadSingle('data:image/svg+xml;base64,PHN2Zy8+', 'logo.png', 'vectorize');
    expect(names[0]).toMatch(/_vectorize_logo\.svg$/);
  });

  it('names JPEG output .jpg (Nano Banana 3 8K and some 2K results are JPEG)', async () => {
    await downloadSingle('data:image/jpeg;base64,AAAA', 'photo.png', 'ultra');
    expect(names[0]).toMatch(/_ultra_photo\.jpg$/);
  });

  it('names JPEG bytes .jpg even when typed image/png (Replicate mislabels NB3 2K output)', async () => {
    await downloadSingle('data:image/png;base64,/9j/4AAQ', 'old.png', 'colorize');
    expect(names[0]).toMatch(/_colorize_old\.jpg$/);
  });

  it('keeps raster output as .png', async () => {
    await downloadSingle('data:image/png;base64,AAAA', 'photo.jpg', 'ultra');
    expect(names[0]).toMatch(/_ultra_photo\.png$/);
  });
});
