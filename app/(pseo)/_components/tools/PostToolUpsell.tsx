'use client';

/**
 * Inline upsell shown after a free tool produced an image.
 * Hands the processed image to the AI upscaler workspace so the user
 * does not have to upload it again.
 */

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, Sparkles } from 'lucide-react';
import { analytics } from '@client/analytics/analyticsClient';
import { useUserStore } from '@client/store/userStore';
import { prepareAuthRedirect } from '@client/utils/authRedirectManager';
import { saveToolHandoffImage } from '@client/utils/tool-image-handoff';

export interface IPostToolUpsellProps {
  /** Image result to hand off. Omit for tools whose output is not an image. */
  blob?: Blob;
  fileName?: string;
  toolId: string;
  /** True once the user downloaded the result: the moment the upsell matters most. */
  hasDownloaded?: boolean;
  /** `result` sits under a processed result; `below_tool` is the page-level CTA. */
  placement?: 'result' | 'below_tool';
}

const DEFAULT_HEADLINE = 'Want it sharper and bigger?';
const DOWNLOADED_HEADLINE = 'Downloaded — sharpen & upscale this result 4× with AI';

/** Headline keyed by what the free tool just did, matched on the tool id. */
const HEADLINES: Array<[RegExp, string]> = [
  [/background|cutout|transparent|-bg\b/, 'Background removed — now make it sharper'],
  [/resize|crop/, 'Resized — keep it crisp at any size'],
  [/metadata|exif/, 'Metadata removed — now enhance the photo'],
  [/compress/, 'Compressed — recover the lost detail'],
  [/convert|heic|pdf|format/, 'Converted — now sharpen it with AI'],
];

function headlineFor(
  toolId: string,
  hasDownloaded: boolean,
  placement: IPostToolUpsellProps['placement']
): string {
  // The page-level CTA renders before any upload, so past-tense copy would be false.
  if (placement === 'below_tool') return DEFAULT_HEADLINE;
  if (hasDownloaded) return DOWNLOADED_HEADLINE;
  return HEADLINES.find(([pattern]) => pattern.test(toolId))?.[1] ?? DEFAULT_HEADLINE;
}

export function PostToolUpsell({
  blob,
  fileName,
  toolId,
  hasDownloaded = false,
  placement = 'result',
}: IPostToolUpsellProps): React.ReactElement {
  const router = useRouter();
  const isAuthenticated = useUserStore(state => state.isAuthenticated);
  const [isSaving, setIsSaving] = useState(false);
  const outputType = blob?.type ?? 'none';
  const outputBytes = blob?.size ?? 0;

  // Once per mounted result: a new blob remounts the impression, a download does not.
  useEffect(() => {
    analytics.track('post_tool_upsell_shown', {
      tool: toolId,
      placement,
      outputType: blob?.type ?? 'none',
      outputBytes: blob?.size ?? 0,
    });
  }, [blob, toolId, placement]);

  const handleClick = async (): Promise<void> => {
    analytics.track('post_tool_upsell_clicked', {
      tool: toolId,
      placement,
      outputType,
      outputBytes,
    });
    setIsSaving(true);
    let handedOff = false;
    try {
      if (blob) {
        await saveToolHandoffImage(blob, fileName ?? 'image', toolId);
        handedOff = true;
      }
    } catch {
      // Private mode or a blocked IndexedDB must not cost the signup: go on without the image.
    }

    try {
      const returnTo = handedOff ? '/dashboard?handoff=tool' : '/dashboard';
      if (isAuthenticated) {
        router.push(returnTo);
        return;
      }

      // Keep the intent through the register modal: the post-auth handler
      // consumes auth_redirect_intent and lands the new user on the returnTo.
      prepareAuthRedirect('tool_upsell', { returnTo });
      router.push('/?signup=1');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      className={`relative overflow-hidden rounded-2xl border bg-gradient-to-br ${
        hasDownloaded ? 'border-accent ring-2 ring-accent/40' : 'border-accent/30'
      } from-accent/10 via-surface to-tertiary/10 p-4 shadow-lg shadow-accent/10 sm:p-5`}
    >
      <div className="flex flex-col items-center gap-4 sm:flex-row">
        <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-accent to-secondary shadow-md shadow-accent/30">
          <Sparkles className="h-5 w-5 text-white" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1 text-center sm:text-left">
          <p className="text-sm font-semibold text-primary">
            {headlineFor(toolId, hasDownloaded, placement)}
          </p>
          <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
            {blob
              ? 'Send this result to the AI upscaler.'
              : 'Enlarge photos and recover detail with AI.'}{' '}
            Free to start, no credit card required.
          </p>
        </div>
        <button
          type="button"
          onClick={handleClick}
          disabled={isSaving}
          className="gradient-cta shine-effect group inline-flex w-full flex-shrink-0 items-center justify-center gap-2 rounded-xl px-6 py-3 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
        >
          {blob ? 'Upscale This Image 4× with AI' : 'Upscale Your Images with AI'}
          <ArrowRight
            className="h-4 w-4 transition-transform group-hover:translate-x-0.5"
            aria-hidden="true"
          />
        </button>
      </div>
    </div>
  );
}
