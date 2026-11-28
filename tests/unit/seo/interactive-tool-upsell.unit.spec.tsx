import React from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockTrack, mockSave, mockPush, authState } = vi.hoisted(() => ({
  mockTrack: vi.fn(),
  mockSave: vi.fn().mockResolvedValue(undefined),
  mockPush: vi.fn(),
  authState: { isAuthenticated: false },
}));

vi.mock('@client/analytics/analyticsClient', () => ({
  analytics: { track: mockTrack },
}));

vi.mock('@client/utils/tool-image-handoff', () => ({
  saveToolHandoffImage: mockSave,
  takeToolHandoffImage: vi.fn(),
}));

vi.mock('@client/store/userStore', () => ({
  useUserStore: (selector: (state: { isAuthenticated: boolean }) => unknown) => selector(authState),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

import { InteractiveTool } from '@/app/(pseo)/_components/tools/InteractiveTool';

const UPSELL_NAME = /upscale this image 4/i;
const TOOL_ID = 'resize-your-image';

function renderTool(outputType: string) {
  const onProcess = vi.fn().mockResolvedValue(new Blob(['out'], { type: outputType }));
  render(
    <InteractiveTool title="Resize Your Image" description="Resize an image" onProcess={onProcess}>
      {({ markResultStale }) => (
        <button type="button" onClick={markResultStale}>
          Change settings
        </button>
      )}
    </InteractiveTool>
  );
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, {
    target: { files: [new File(['in'], 'photo.jpg', { type: 'image/jpeg' })] },
  });
  return onProcess;
}

async function processImage(outputType = 'image/png') {
  renderTool(outputType);
  fireEvent.click(screen.getByRole('button', { name: 'Process Image' }));
  await waitFor(() =>
    expect(mockTrack).toHaveBeenCalledWith('interactive_tool_processed', expect.anything())
  );
}

describe('interactive tool upsell handoff', () => {
  beforeEach(() => {
    authState.isAuthenticated = false;
    mockTrack.mockClear();
    mockPush.mockClear();
    mockSave.mockReset().mockResolvedValue(undefined);
  });

  test('upsell hides while the result is stale and uses the gradient CTA style', async () => {
    await processImage();
    const upsell = screen.getByRole('button', { name: UPSELL_NAME });
    expect(upsell.className).toContain('gradient-cta');

    fireEvent.click(screen.getByRole('button', { name: 'Change settings' }));

    expect(screen.queryByRole('button', { name: UPSELL_NAME })).toBeNull();
  });

  test('upsell appears only after processing and fires processed event', async () => {
    renderTool('image/png');

    expect(screen.queryByRole('button', { name: UPSELL_NAME })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Process Image' }));

    const upsell = await screen.findByRole('button', { name: UPSELL_NAME });
    expect(upsell).toBeVisible();
    expect(mockTrack).toHaveBeenCalledWith('interactive_tool_processed', {
      tool: TOOL_ID,
      outputType: 'image/png',
      outputBytes: 3,
    });
  });

  test('logged-out click saves the handoff and opens register with a dashboard return path', async () => {
    await processImage();

    fireEvent.click(screen.getByRole('button', { name: UPSELL_NAME }));

    await waitFor(() =>
      expect(mockSave).toHaveBeenCalledWith(expect.any(Blob), 'photo-processed.png', TOOL_ID)
    );
    expect(mockTrack).toHaveBeenCalledWith('post_tool_upsell_clicked', {
      tool: TOOL_ID,
      placement: 'result',
      outputType: 'image/png',
      outputBytes: 3,
    });
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/?signup=1'));
    expect(localStorage.setItem).toHaveBeenCalledWith(
      'auth_redirect_intent',
      expect.stringContaining('/dashboard?handoff=tool')
    );
  });

  test('logged-in click navigates straight to the dashboard handoff', async () => {
    authState.isAuthenticated = true;
    await processImage();

    fireEvent.click(screen.getByRole('button', { name: UPSELL_NAME }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/dashboard?handoff=tool'));
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });

  test('download click fires downloaded event', async () => {
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await processImage();

    fireEvent.click(screen.getByRole('button', { name: 'Download Result' }));

    expect(mockTrack).toHaveBeenCalledWith('interactive_tool_downloaded', {
      tool: TOOL_ID,
      outputType: 'image/png',
      outputBytes: 3,
    });
    anchorClick.mockRestore();
  });

  test('non-image output shows no upsell', async () => {
    await processImage('application/pdf');

    expect(screen.queryByRole('button', { name: UPSELL_NAME })).toBeNull();
    expect(mockTrack).toHaveBeenCalledWith('interactive_tool_processed', {
      tool: TOOL_ID,
      outputType: 'application/pdf',
      outputBytes: 3,
    });
  });
});

describe('interactive tool upsell funnel telemetry', () => {
  beforeEach(() => {
    authState.isAuthenticated = false;
    mockTrack.mockClear();
    mockPush.mockClear();
    mockSave.mockReset().mockResolvedValue(undefined);
  });

  const shownCalls = () =>
    mockTrack.mock.calls.filter(([event]) => event === 'post_tool_upsell_shown');

  test('fires post_tool_upsell_shown once per mounted result', async () => {
    await processImage();
    await screen.findByRole('button', { name: UPSELL_NAME });

    expect(shownCalls()).toEqual([
      [
        'post_tool_upsell_shown',
        { tool: TOOL_ID, placement: 'result', outputType: 'image/png', outputBytes: 3 },
      ],
    ]);

    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    fireEvent.click(screen.getByRole('button', { name: 'Download Result' }));
    anchorClick.mockRestore();

    expect(shownCalls()).toHaveLength(1);
  });

  test('highlights the upsell after the user downloads the result', async () => {
    await processImage();
    expect(screen.queryByText(/downloaded — sharpen & upscale this result 4× with ai/i)).toBeNull();

    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    fireEvent.click(screen.getByRole('button', { name: 'Download Result' }));
    anchorClick.mockRestore();

    expect(
      screen.getByText(/downloaded — sharpen & upscale this result 4× with ai/i)
    ).toBeVisible();
    expect(screen.getByText(/free to start, no credit card required/i)).toBeVisible();
  });

  test('renders the upsell directly beneath the action row', async () => {
    await processImage();
    const actionRow = screen.getByRole('button', { name: 'Download Result' }).parentElement!;
    const upsellSlot = actionRow.nextElementSibling!;

    expect(upsellSlot.contains(screen.getByRole('button', { name: UPSELL_NAME }))).toBe(true);
  });

  test('tracks the click and still navigates when the IndexedDB handoff fails', async () => {
    mockSave.mockRejectedValue(new Error('IndexedDB blocked'));
    await processImage();

    fireEvent.click(screen.getByRole('button', { name: UPSELL_NAME }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/?signup=1'));
    expect(mockTrack).toHaveBeenCalledWith(
      'post_tool_upsell_clicked',
      expect.objectContaining({ tool: TOOL_ID, placement: 'result' })
    );
  });
});

describe('PostToolUpsell contextual copy', () => {
  test.each([
    ['background-remover', /background removed/i],
    ['image-cutout', /background removed/i],
    ['resize-your-image', /resized/i],
    ['crop-your-image', /resized/i],
    ['convert-image-format', /converted/i],
    ['convert-heic-to-jpeg-or-png', /converted/i],
    ['remove-metadata-from-photo', /metadata removed/i],
    ['compress-your-image', /compressed/i],
  ])('%s gets its own headline', async (toolId, headline) => {
    const { PostToolUpsell } = await import('@/app/(pseo)/_components/tools/PostToolUpsell');
    render(<PostToolUpsell toolId={toolId} blob={new Blob(['x'], { type: 'image/png' })} />);

    expect(screen.getByText(headline)).toBeVisible();
    expect(screen.getByText(/free to start, no credit card required/i)).toBeVisible();
  });
});

describe('BackgroundRemover keeps the result, download and upsell in view', () => {
  const source = readFileSync(
    path.join(process.cwd(), 'app/(pseo)/_components/tools/BackgroundRemover.tsx'),
    'utf8'
  );

  test('passes an explicit tool id', () => {
    expect(source).toMatch(/<InteractiveTool[\s\S]*?toolId="background-remover"/);
  });

  test('caps both preview heights', () => {
    expect(source.match(/aspect-square[^"]*max-h-72 sm:max-h-80/g)).toHaveLength(2);
  });
});

describe('tool image handoff', () => {
  test('takeToolHandoffImage returns null when IndexedDB is unavailable', async () => {
    const scope = globalThis as { indexedDB?: IDBFactory };
    const original = scope.indexedDB;
    delete scope.indexedDB;

    try {
      const actual = await vi.importActual<typeof import('@client/utils/tool-image-handoff')>(
        '@client/utils/tool-image-handoff'
      );
      await expect(actual.takeToolHandoffImage()).resolves.toBeNull();
    } finally {
      if (original) scope.indexedDB = original;
    }
  });
});
