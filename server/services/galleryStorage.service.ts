/**
 * Gallery Storage Service
 * Handles saving, listing, and deleting User Gallery Images
 */

import { randomUUID } from 'crypto';
import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import { beginCutoverWrite } from '@server/cloudflare/cutover-write';
import { supabaseAdmin } from '../supabase/supabaseAdmin';
import {
  buildSavedKey,
  deleteObject,
  head,
  presignGet,
  put,
  R2_PRIVATE_BUCKET,
} from './r2-storage.service';
import { resolveGalleryObjectKeys } from './gallery-expiry-read.service';
import {
  GALLERY_STORAGE_CONFIG,
  GALLERY_QUERY_CONFIG,
  getGalleryLimit,
  type GalleryTier,
} from '@shared/config/gallery.config';
import { GALLERY_FETCH_CONFIG } from '@shared/config/gallery.config';
import type {
  IGalleryImage,
  IGalleryListResponse,
  IGalleryStats,
} from '@shared/types/gallery.types';
import type { ProcessingMode } from '@shared/config/subscription.types';

// =============================================================================
// Configuration
// =============================================================================

/**
 * Signed URL expiration time in seconds (1 hour)
 */
const SIGNED_URL_EXPIRES_IN = 3600;

type GalleryImageMimeType = (typeof GALLERY_STORAGE_CONFIG.allowedMimeTypes)[number];

interface IPreparedGalleryImage {
  buffer: Buffer;
  contentType: GalleryImageMimeType;
  extension: string;
  width: number;
  height: number;
}

// =============================================================================
// Types
// =============================================================================

/**
 * Metadata for saving an image
 */
export interface ISaveImageMetadata {
  /** Original filename from upload */
  filename: string;
  /** Image width in pixels */
  width?: number;
  /** Image height in pixels */
  height?: number;
  /** AI model used for processing */
  modelUsed?: string;
  /** Processing mode applied */
  processingMode?: ProcessingMode;
}

/**
 * Result of saving an image
 */
export interface ISaveImageResult {
  /** The saved image record */
  image: IGalleryImage;
  /** Signed URL for viewing (time-limited) */
  signedUrl: string;
  /** Signed URL for gallery thumbnail (time-limited) */
  thumbnailSignedUrl: string;
}

interface ISaveImageBufferInput {
  buffer: Buffer;
  contentType: string;
  metadata: ISaveImageMetadata;
}

// =============================================================================
// PUBLIC FUNCTIONS
// =============================================================================

/**
 * Save an image to the user's gallery
 *
 * @param userId - The user's ID
 * @param imageUrl - URL of the image to fetch and save (CDN URL from processing result)
 * @param metadata - Additional metadata about the image
 * @returns The saved image record with signed URL
 * @throws Error if save fails or tier limit is exceeded
 */
export async function saveImage(
  userId: string,
  imageUrl: string,
  metadata: ISaveImageMetadata
): Promise<ISaveImageResult> {
  // 1. Check tier limit before proceeding
  const usage = await getUsage(userId);
  if (!usage.can_save_more) {
    throw new Error(
      `Gallery limit exceeded. You have reached the maximum of ${usage.max_allowed} images for your plan.`
    );
  }

  // 2. Validate URL domain (SSRF protection)
  const url = new URL(imageUrl);
  const hostname = url.hostname.toLowerCase();
  const isAllowedDomain = GALLERY_FETCH_CONFIG.allowedDomains.some(
    allowed => hostname === allowed || hostname.endsWith(`.${allowed}`)
  );
  if (!isAllowedDomain) {
    throw new Error(`Image URL must be from an allowed domain. Received: ${hostname}`);
  }

  // 3. Fetch the image from the CDN URL with timeout and size limits
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), GALLERY_FETCH_CONFIG.fetchTimeoutMs);

  let response: Response;
  try {
    response = await fetch(imageUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'MyImageUpscaler-Gallery/1.0',
      },
    });
  } catch (fetchError) {
    clearTimeout(timeoutId);
    if (fetchError instanceof Error && fetchError.name === 'AbortError') {
      throw new Error('Image fetch timed out');
    }
    throw new Error(
      `Failed to fetch image: ${fetchError instanceof Error ? fetchError.message : 'Unknown error'}`
    );
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    throw new Error(`Failed to fetch image from URL: ${response.status}`);
  }

  // 4. Check content-length before downloading (DoS protection)
  const contentLength = response.headers.get('content-length');
  if (contentLength) {
    const size = parseInt(contentLength, 10);
    if (size > GALLERY_STORAGE_CONFIG.maxFileSizeBytes) {
      throw new Error(
        `Image size (${(size / 1024 / 1024).toFixed(2)}MB) exceeds maximum allowed (${(GALLERY_STORAGE_CONFIG.maxFileSizeBytes / 1024 / 1024).toFixed(0)}MB)`
      );
    }
  }

  const contentType = response.headers.get('content-type');
  const imageBuffer = Buffer.from(await response.arrayBuffer());

  return saveImageBufferInternal(userId, usage.max_allowed, {
    buffer: imageBuffer,
    contentType: contentType ?? 'image/png',
    metadata,
  });
}

export async function saveUploadedImage(
  userId: string,
  fileBuffer: Buffer,
  contentType: string,
  metadata: ISaveImageMetadata
): Promise<ISaveImageResult> {
  const usage = await getUsage(userId);
  if (!usage.can_save_more) {
    throw new Error(
      `Gallery limit exceeded. You have reached the maximum of ${usage.max_allowed} images for your plan.`
    );
  }

  return saveImageBufferInternal(userId, usage.max_allowed, {
    buffer: fileBuffer,
    contentType,
    metadata,
  });
}

async function saveImageBufferInternal(
  userId: string,
  galleryLimit: number,
  { buffer: imageBuffer, contentType, metadata }: ISaveImageBufferInput
): Promise<ISaveImageResult> {
  const mime = parseAndValidateImageMime(contentType);

  if (imageBuffer.length > GALLERY_STORAGE_CONFIG.maxFileSizeBytes) {
    throw new Error(
      `Image size (${(imageBuffer.length / 1024 / 1024).toFixed(2)}MB) exceeds maximum allowed (${(GALLERY_STORAGE_CONFIG.maxFileSizeBytes / 1024 / 1024).toFixed(0)}MB)`
    );
  }

  const preparedImage = prepareImageForStorage(
    imageBuffer,
    (mime as GalleryImageMimeType | undefined) ?? 'image/png',
    metadata
  );

  const db = configuredApplicationDatabase('GALLERY_WRITES_ON_D1');
  const storagePath = `${userId}/${randomUUID()}.${preparedImage.extension}`;
  const key = buildSavedKey(storagePath);
  const finish = await beginCutoverWrite(
    'gallery-save:' + storagePath,
    db ? 'cloudflare' : 'supabase'
  );
  await put(
    R2_PRIVATE_BUCKET,
    key,
    preparedImage.buffer as unknown as Parameters<typeof put>[2],
    preparedImage.contentType
  );

  const record = {
    user_id: userId,
    storage_path: storagePath,
    original_filename: metadata.filename,
    file_size_bytes: preparedImage.buffer.length,
    width: preparedImage.width,
    height: preparedImage.height,
    model_used: metadata.modelUsed ?? 'unknown',
    processing_mode: metadata.processingMode ?? 'both',
    storage_backend: 'r2',
  };
  let dbRecord: IGalleryImage;
  if (db) {
    // An uncertain insert result retains the object because the row may have committed.
    const [inserted] = await db.batch([
      db
        .prepare(
          `INSERT INTO saved_images
           (id, user_id, storage_path, original_filename, file_size_bytes, width, height,
            model_used, processing_mode, storage_backend, created_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'r2', ?
           WHERE (SELECT count(*) FROM saved_images WHERE user_id = ?) < ?
           RETURNING *`
        )
        .bind(
          randomUUID(),
          userId,
          storagePath,
          record.original_filename,
          record.file_size_bytes,
          record.width,
          record.height,
          record.model_used,
          record.processing_mode,
          new Date().toISOString().replace('Z', '000Z'),
          userId,
          galleryLimit
        ),
    ]);
    if (inserted.results.length === 0) {
      // This result proves the insert did not commit, so the upload has no live row.
      try {
        await deleteObject(R2_PRIVATE_BUCKET, key);
        if (finish && (await head(R2_PRIVATE_BUCKET, key)).status === 404)
          await finish('aborted', 'Gallery quota reached and upload removed ' + storagePath);
      } catch (error) {
        console.error('Failed to remove an unreferenced gallery upload:', error);
      }
      throw new Error(
        `Gallery limit exceeded. You have reached the maximum of ${galleryLimit} images for your plan.`
      );
    }
    dbRecord = inserted.results[0] as IGalleryImage;
  } else {
    const { data, error } = await supabaseAdmin
      .from('saved_images')
      .insert(record)
      .select()
      .single();
    if (error) throw new Error(`Failed to save image record: ${error.message}`);
    dbRecord = data as IGalleryImage;
  }

  await finish?.('committed', 'Gallery image saved ' + dbRecord.id);

  // 12. Generate signed URL for viewing
  const signedUrl = await generateSignedUrl(storagePath);
  const thumbnailSignedUrl = generateThumbnailUrl(dbRecord.id);

  return {
    image: dbRecord,
    signedUrl,
    thumbnailSignedUrl,
  };
}

function parseAndValidateImageMime(contentType: string): GalleryImageMimeType {
  const mime = contentType.split(';')[0].trim().toLowerCase();
  if (!GALLERY_STORAGE_CONFIG.allowedMimeTypes.includes(mime as GalleryImageMimeType)) {
    throw new Error(
      `Invalid image type: ${mime}. Allowed types: ${GALLERY_STORAGE_CONFIG.allowedMimeTypes.join(', ')}`
    );
  }

  return mime as GalleryImageMimeType;
}

/**
 * Prepare an image buffer for gallery storage.
 *
 * @param buffer - Image data as buffer
 * @returns Original image buffer
 */
export async function compressForGallery(buffer: Buffer): Promise<Buffer> {
  return buffer;
}

function prepareImageForStorage(
  imageBuffer: Buffer,
  sourceContentType: GalleryImageMimeType,
  metadata: ISaveImageMetadata
): IPreparedGalleryImage {
  return {
    buffer: imageBuffer,
    contentType: sourceContentType,
    extension: extensionForMimeType(sourceContentType),
    width: metadata.width ?? 1,
    height: metadata.height ?? 1,
  };
}

function extensionForMimeType(mimeType: GalleryImageMimeType): string {
  switch (mimeType) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
  }
}

/**
 * Sort order type for listing images
 */
export type GallerySortOrder = 'created_at_desc' | 'created_at_asc';

/**
 * List images from a user's gallery with pagination
 *
 * @param userId - The user's ID
 * @param page - Page number (1-indexed)
 * @param limit - Number of items per page
 * @param sortOrder - Sort order (created_at_desc or created_at_asc)
 * @returns Paginated list of images with signed URLs
 */
export async function listImages(
  userId: string,
  page: number = 1,
  limit: number = GALLERY_QUERY_CONFIG.defaultPageSize,
  sortOrder: GallerySortOrder = GALLERY_QUERY_CONFIG.defaultSortOrder as GallerySortOrder
): Promise<IGalleryListResponse> {
  // Clamp page and limit to valid ranges
  const validPage = Math.max(1, page);
  const validLimit = Math.min(Math.max(1, limit), GALLERY_QUERY_CONFIG.maxPageSize);

  const offset = (validPage - 1) * validLimit;

  // Determine sort direction
  const ascending = sortOrder === 'created_at_asc';

  const db = configuredApplicationDatabase('GALLERY_READS_ON_D1');
  let images: IGalleryImage[];
  let total: number;
  if (db) {
    const [rows, count] = await db.batch([
      db
        .prepare(
          `SELECT * FROM saved_images WHERE user_id = ?
          ORDER BY created_at ${ascending ? 'ASC' : 'DESC'}, id LIMIT ? OFFSET ?`
        )
        .bind(userId, validLimit, offset),
      db.prepare('SELECT count(*) AS total FROM saved_images WHERE user_id = ?').bind(userId),
    ]);
    images = rows.results as IGalleryImage[];
    ({ total } = count.results[0] as { total: number });
  } else {
    const { data, error, count } = await supabaseAdmin
      .from('saved_images')
      .select('*', { count: 'exact' })
      .eq('user_id', userId)
      .order('created_at', { ascending })
      .range(offset, offset + validLimit - 1);

    if (error) throw new Error(`Failed to list images: ${error.message}`);
    images = (data as IGalleryImage[]) ?? [];
    total = count ?? 0;
  }

  // Generate signed URLs for each image. One unreadable or unknown backend must
  // not make the whole gallery unavailable, so each row is signed independently
  // and dropped on failure.
  //
  // A deleting R2 image is served from its verified archive until expiry completes.
  const objectKeys = await resolveGalleryObjectKeys(
    userId,
    images
      .filter(image => image.storage_backend === 'r2')
      .map(image => ({ id: image.id, storage_path: image.storage_path }))
  );

  const signedUrlResults = await Promise.allSettled(
    images.map(async image => {
      const signedUrl = await signGalleryReadUrl(image, objectKeys);

      return {
        ...image,
        signed_url: signedUrl,
        thumbnail_signed_url: generateThumbnailUrl(image.id),
      };
    })
  );
  const imagesWithUrls = signedUrlResults.flatMap((result, index) => {
    if (result.status === 'fulfilled') {
      return [result.value];
    }

    const image = images[index];
    console.error('Failed to generate gallery signed URL', {
      imageId: image?.id,
      storagePath: image?.storage_path,
      error: result.reason instanceof Error ? result.reason.message : result.reason,
    });
    return [];
  });

  return {
    images: imagesWithUrls,
    total,
    page: validPage,
    page_size: validLimit,
    has_more: offset + validLimit < total,
  };
}

/**
 * Delete an image from the user's gallery
 *
 * @param userId - The user's ID
 * @param imageId - The image ID to delete
 * @returns True if deletion was successful
 * @throws Error if image not found or not owned by user
 */
export async function deleteImage(userId: string, imageId: string): Promise<boolean> {
  const db = configuredApplicationDatabase('GALLERY_WRITES_ON_D1');
  const { data: image, error: fetchError } = db
    ? {
        data: (
          await db.batch([
            db
              .prepare(
                'SELECT id, storage_path, storage_backend FROM saved_images WHERE id = ? AND user_id = ?'
              )
              .bind(imageId, userId),
          ])
        )[0].results[0] as
          | Pick<IGalleryImage, 'id' | 'storage_path' | 'storage_backend'>
          | undefined,
        error: null,
      }
    : await supabaseAdmin
        .from('saved_images')
        .select('id, storage_path, storage_backend')
        .eq('id', imageId)
        .eq('user_id', userId)
        .maybeSingle();

  if (fetchError) {
    throw new Error(`Failed to verify image ownership: ${fetchError.message}`);
  }

  if (!image) {
    throw new Error('Image not found or you do not have permission to delete it');
  }

  if (image.storage_backend !== 'r2') throw new Error('Unsupported gallery storage backend');

  const key = buildSavedKey(image.storage_path);
  const finish = await beginCutoverWrite(
    'gallery-delete:' + imageId + ':' + randomUUID(),
    db ? 'cloudflare' : 'supabase'
  );
  await deleteObject(R2_PRIVATE_BUCKET, key);
  const remaining = await head(R2_PRIVATE_BUCKET, key);
  if (remaining.status !== 404) {
    throw new Error('Unable to confirm image removal from storage');
  }

  const { data: deleted, error: dbError } = db
    ? {
        data: (
          await db.batch([
            db
              .prepare(
                `DELETE FROM saved_images WHERE id = ? AND user_id = ?
               AND storage_path = ? AND storage_backend = 'r2' RETURNING id`
              )
              .bind(imageId, userId, image.storage_path),
          ])
        )[0].results[0],
        error: null,
      }
    : await supabaseAdmin
        .from('saved_images')
        .delete()
        .eq('id', imageId)
        .eq('user_id', userId)
        .eq('storage_path', image.storage_path)
        .eq('storage_backend', 'r2')
        .select('id')
        .maybeSingle();

  if (dbError) {
    throw new Error(`Failed to delete image record: ${dbError.message}`);
  }

  if (!deleted) throw new Error('Image changed before deletion; please retry');
  await finish?.('committed', 'Gallery image deleted ' + imageId);
  return true;
}

/**
 * Get gallery usage statistics for a user
 *
 * @param userId - The user's ID
 * @param tier - The user's subscription tier (optional, fetched if not provided)
 * @returns Gallery usage stats including count and limit
 */
export async function getUsage(userId: string, tier?: GalleryTier): Promise<IGalleryStats> {
  const db = configuredApplicationDatabase('GALLERY_READS_ON_D1');
  let currentCount: number;
  let profile: { subscription_status: string | null; subscription_tier: string | null } | null =
    null;
  if (db) {
    const [count, profiles] = await db.batch([
      db.prepare('SELECT count(*) AS total FROM saved_images WHERE user_id = ?').bind(userId),
      ...(!tier
        ? [
            db
              .prepare('SELECT subscription_tier, subscription_status FROM profiles WHERE id = ?')
              .bind(userId),
          ]
        : []),
    ]);
    currentCount = (count.results[0] as { total: number }).total;
    profile =
      (profiles?.results[0] as
        | { subscription_status: string | null; subscription_tier: string | null }
        | undefined) ?? null;
  } else {
    const { count, error } = await supabaseAdmin
      .from('saved_images')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', userId);

    if (error) throw new Error(`Failed to get image count: ${error.message}`);
    currentCount = count ?? 0;
    if (!tier) {
      const { data } = await supabaseAdmin
        .from('profiles')
        .select('subscription_tier, subscription_status')
        .eq('id', userId)
        .maybeSingle();
      profile = data;
    }
  }

  let userTier = tier;
  if (!userTier) {
    // Determine tier based on subscription status
    if (profile?.subscription_status === 'active' || profile?.subscription_status === 'trialing') {
      userTier = (profile.subscription_tier as GalleryTier) || 'hobby';
    } else {
      userTier = 'free';
    }
  }

  const maxAllowed = getGalleryLimit(userTier);

  return {
    current_count: currentCount,
    max_allowed: maxAllowed,
    total_size_bytes: 0, // Would require aggregation query - skip for now
    can_save_more: currentCount < maxAllowed,
  };
}

// =============================================================================
// PRIVATE HELPERS
// =============================================================================

/**
 * Generate a signed URL for viewing a private image
 *
 * @param storagePath - Path in Storage Bucket
 * @returns Signed URL valid for 1 hour
 */
async function generateSignedUrl(storagePath: string): Promise<string> {
  return presignGet(R2_PRIVATE_BUCKET, buildSavedKey(storagePath), SIGNED_URL_EXPIRES_IN);
}

async function signGalleryReadUrl(
  image: IGalleryImage,
  objectKeys: Map<string, string>
): Promise<string> {
  if (image.storage_backend !== 'r2') {
    throw new Error(`Unsupported gallery storage backend: ${String(image.storage_backend)}`);
  }
  const objectKey = objectKeys.get(image.id) ?? buildSavedKey(image.storage_path);
  return presignGet(R2_PRIVATE_BUCKET, objectKey, SIGNED_URL_EXPIRES_IN);
}

function generateThumbnailUrl(imageId: string): string {
  return `/api/gallery/thumb/${encodeURIComponent(imageId)}`;
}
