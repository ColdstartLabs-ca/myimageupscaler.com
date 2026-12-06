/**
 * Gallery Storage Service Unit Tests (R2 object store, D1 rows)
 *
 * Contract under test (SQR02):
 * - saveImage writes prepared bytes to the private R2 bucket under the saved key
 *   (`put(R2_PRIVATE_BUCKET, buildSavedKey(relativePath), bytes, mime)`).
 * - An uncertain DB insert retains the uploaded R2 object; a lost response may follow a commit.
 * - `signed_url` is a 1-hour presigned R2 GET; `thumbnail_signed_url` points at the
 *   DB-id thumb route (`/api/gallery/thumb/<id>`).
 * - deleteImage is ownership scoped, removes the R2 object, confirms 404 with a HEAD,
 *   and only then deletes the exact id/user DB row. R2 errors, a still-present object,
 *   and HEAD failures all keep the DB row.
 */

import { describe, test, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Mock setup - must be hoisted before imports
// =============================================================================

interface IStatement {
  sql: string;
  values: unknown[];
}

const h = vi.hoisted(() => {
  const state = {
    usageCount: 0 as number,
    profile: null as unknown,
    listRows: [] as unknown[],
    listTotal: 0 as number,
    registryRows: [] as unknown[],
    registryError: null as unknown,
    insertRows: [{ id: 'db-img-1' }] as unknown[],
    ownership: null as unknown,
    deleteRows: [{ id: 'img-1' }] as unknown[],
  };
  const statements: { sql: string; values: unknown[] }[] = [];
  return { state, statements };
});

const cloudflareContext = vi.hoisted(() => vi.fn());

vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: cloudflareContext }));

const r2 = vi.hoisted(() => ({
  put: vi.fn(async () => undefined),
  presignGet: vi.fn(async () => 'https://r2.example/signed'),
  deleteObject: vi.fn(async () => undefined),
  head: vi.fn(async () => new Response(null, { status: 404 })),
  buildSavedKey: vi.fn((storagePath: string) => `saved/${storagePath}`),
}));

vi.mock('@server/services/r2-storage.service', () => ({
  put: r2.put,
  presignGet: r2.presignGet,
  deleteObject: r2.deleteObject,
  head: r2.head,
  buildSavedKey: r2.buildSavedKey,
  R2_PRIVATE_BUCKET: 'miu-private',
}));

import {
  saveImage,
  saveUploadedImage,
  listImages,
  deleteImage,
  getUsage,
  compressForGallery,
} from '@server/services/galleryStorage.service';
import { GALLERY_LIMITS, type GalleryTier } from '@shared/config/gallery.config';

const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;

const SAVED_KEY_PATTERN = /^saved\/user-123\/.+\.png$/;

function imageResponse(bytes = [1, 2, 3]) {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: { 'content-type': 'image/png' },
  });
}

/** Fake D1 binding that answers each statement by its SQL text and records it. */
const database = {
  prepare: (sql: string) => ({ bind: (...values: unknown[]): IStatement => ({ sql, values }) }),
  batch: vi.fn(async (statements: IStatement[]) => {
    h.statements.push(...statements);
    return statements.map(({ sql }) => {
      if (sql.includes('INSERT INTO saved_images')) return { results: h.state.insertRows };
      if (sql.includes('DELETE FROM saved_images')) return { results: h.state.deleteRows };
      if (sql.includes('FROM gallery_expiry_backups')) {
        if (h.state.registryError) throw new Error('registry down');
        return { results: h.state.registryRows };
      }
      if (sql.includes('SELECT id, storage_path, storage_backend FROM saved_images'))
        return { results: h.state.ownership ? [h.state.ownership] : [] };
      if (sql.includes('SELECT * FROM saved_images')) return { results: h.state.listRows };
      if (sql.includes('FROM profiles')) {
        return { results: h.state.profile ? [h.state.profile] : [] };
      }
      if (sql.includes('count(*) AS total')) {
        return { results: [{ total: h.state.listRows.length || h.state.usageCount }] };
      }
      throw new Error(`unexpected query: ${sql}`);
    });
  }),
};

function sqlCalls(fragment: string): IStatement[] {
  return h.statements.filter(({ sql }) => sql.includes(fragment));
}

// =============================================================================
// Tests
// =============================================================================

describe('Gallery Storage Service (R2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cloudflareContext.mockReturnValue({ env: { APP_DB: database } });
    r2.put.mockResolvedValue(undefined);
    r2.presignGet.mockResolvedValue('https://r2.example/signed');
    r2.deleteObject.mockResolvedValue(undefined);
    r2.head.mockResolvedValue(new Response(null, { status: 404 }));
    h.statements.length = 0;
    h.state.usageCount = 0;
    h.state.profile = null;
    h.state.listRows = [];
    h.state.registryRows = [];
    h.state.registryError = null;
    h.state.insertRows = [{ id: 'db-img-1' }];
    h.state.ownership = null;
    h.state.deleteRows = [{ id: 'img-1' }];
    fetchMock.mockResolvedValue(imageResponse());
  });

  describe('compressForGallery', () => {
    test('should compress image and convert to WebP', async () => {
      const compressed = await compressForGallery(Buffer.from('test-image-data'));
      expect(compressed).toBeInstanceOf(Buffer);
    });
  });

  describe('saveImage', () => {
    test('should reject save when over tier limit', async () => {
      h.state.usageCount = GALLERY_LIMITS.free;

      await expect(
        saveImage('user-123', 'https://replicate.delivery/test.png', { filename: 'test.png' })
      ).rejects.toThrow(/limit exceeded/i);
      expect(r2.put).not.toHaveBeenCalled();
    });

    test('should validate image URL format', async () => {
      await expect(
        saveImage('user-123', 'not-a-valid-url', { filename: 'test.png' })
      ).rejects.toThrow();
    });

    test.each(['https://evil.com/malicious.png', 'https://example.com/storage/image.png'])(
      'rejects unsupported image sources before fetching (%s)',
      async url => {
        await expect(saveImage('user-123', url, { filename: 'test.png' })).rejects.toThrow(
          /allowed domain/i
        );
        expect(fetchMock).not.toHaveBeenCalled();
      }
    );

    test('uploads the prepared bytes to the private R2 bucket under the saved key', async () => {
      await saveImage('user-123', 'https://replicate.delivery/result.png', {
        filename: 'result.png',
        width: 10,
        height: 10,
      });

      expect(r2.buildSavedKey).toHaveBeenCalledWith(expect.stringMatching(/^user-123\/.+\.png$/));
      expect(r2.put).toHaveBeenCalledWith(
        'miu-private',
        expect.stringMatching(SAVED_KEY_PATTERN),
        expect.any(Buffer),
        'image/png'
      );
    });

    test('returns a 1-hour presigned read URL and a DB-id thumbnail URL', async () => {
      const result = await saveImage('user-123', 'https://replicate.delivery/result.png', {
        filename: 'result.png',
        width: 10,
        height: 10,
      });

      expect(r2.presignGet).toHaveBeenCalledWith(
        'miu-private',
        expect.stringMatching(SAVED_KEY_PATTERN),
        3600
      );
      expect(result.signedUrl).toBe('https://r2.example/signed');
      expect(result.thumbnailSignedUrl).toBe('/api/gallery/thumb/db-img-1');
    });

    test('records storage_backend r2 on the new row so the object is read from R2', async () => {
      await saveImage('user-123', 'https://replicate.delivery/result.png', {
        filename: 'result.png',
        width: 10,
        height: 10,
      });

      const [insert] = sqlCalls('INSERT INTO saved_images');
      expect(insert.sql).toMatch(/'r2'/);
      expect(insert.values).toEqual(expect.arrayContaining(['user-123', GALLERY_LIMITS.free]));
    });

    test('guards the D1 image insert with the tier limit', async () => {
      await saveUploadedImage('user-123', Buffer.from([1, 2, 3]), 'image/png', {
        filename: 'uploaded.png',
        width: 10,
        height: 10,
      });

      const [insert] = sqlCalls('INSERT INTO saved_images');
      expect(insert.sql).toMatch(/INSERT INTO saved_images.*WHERE.*count\(\*\).*RETURNING/s);
    });

    test('removes the unreferenced upload when the guarded insert is refused', async () => {
      h.state.insertRows = [];

      await expect(
        saveImage('user-123', 'https://replicate.delivery/result.png', {
          filename: 'result.png',
          width: 10,
          height: 10,
        })
      ).rejects.toThrow(/limit exceeded/i);

      expect(r2.put).toHaveBeenCalled();
      expect(r2.deleteObject).toHaveBeenCalledWith(
        'miu-private',
        expect.stringMatching(SAVED_KEY_PATTERN)
      );
    });

    test('retains the uploaded R2 object when a committed insert response is lost', async () => {
      database.batch.mockImplementationOnce(async statements => {
        h.statements.push(...statements);
        return statements.map(() => ({ results: [{ total: 0 }] }));
      });
      database.batch.mockRejectedValueOnce(new Error('response lost after commit'));

      await expect(
        saveImage('user-123', 'https://replicate.delivery/result.png', {
          filename: 'result.png',
          width: 10,
          height: 10,
        })
      ).rejects.toThrow(/response lost/i);

      expect(r2.put).toHaveBeenCalled();
      expect(r2.deleteObject).not.toHaveBeenCalled();
    });
  });

  describe('listImages', () => {
    test('should return paginated list of images', async () => {
      const result = await listImages('user-123', 1, 20);

      expect(result.images).toBeDefined();
      expect(result.page).toBe(1);
      expect(result.page_size).toBe(20);
      expect(typeof result.total).toBe('number');
      expect(typeof result.has_more).toBe('boolean');
    });

    test('does no registry query when the page has no images', async () => {
      await listImages('user-123', 1, 20);

      expect(sqlCalls('FROM gallery_expiry_backups')).toHaveLength(0);
    });

    test('serves a deleting image from its immutable archive key', async () => {
      const sha = 'a'.repeat(64);
      h.state.listRows = [
        {
          id: 'img-1',
          user_id: 'user-123',
          storage_path: 'user-123/abc.png',
          storage_backend: 'r2',
          created_at: 'x',
        },
      ];
      h.state.registryRows = [
        {
          image_id: 'img-1',
          user_id: 'user-123',
          storage_path: 'user-123/abc.png',
          sha256: sha,
          archive_key: `archive/gallery/img-1/${sha}`,
        },
      ];

      await listImages('user-123', 1, 20);

      expect(r2.presignGet).toHaveBeenCalledWith(
        'miu-private',
        `archive/gallery/img-1/${sha}`,
        3600
      );
    });

    test('fails closed when the registry lookup errors, never signing the original', async () => {
      h.state.listRows = [
        {
          id: 'img-1',
          user_id: 'user-123',
          storage_path: 'user-123/abc.png',
          storage_backend: 'r2',
        },
      ];
      h.state.registryError = { message: 'registry down' };

      await expect(listImages('user-123', 1, 20)).rejects.toThrow(/registry down/i);
      expect(r2.presignGet).not.toHaveBeenCalled();
    });

    test('drops a legacy row while signing supported rows from private R2', async () => {
      h.state.listRows = [
        {
          id: 'img-1',
          user_id: 'user-123',
          storage_path: 'user-123/legacy.png',
          storage_backend: 'legacy',
        },
        {
          id: 'img-2',
          user_id: 'user-123',
          storage_path: 'user-123/saved.png',
          storage_backend: 'r2',
        },
      ];

      const result = await listImages('user-123', 1, 20);

      expect(result.images.map(image => image.id)).toEqual(['img-2']);
      expect(r2.presignGet).toHaveBeenCalledExactlyOnceWith(
        'miu-private',
        'saved/user-123/saved.png',
        3600
      );
    });

    test('fails closed on an unknown or absent backend without signing', async () => {
      h.state.listRows = [
        { id: 'img-1', user_id: 'user-123', storage_path: 'user-123/a.png' },
        {
          id: 'img-2',
          user_id: 'user-123',
          storage_path: 'user-123/b.png',
          storage_backend: 'gcs',
        },
      ];

      const result = await listImages('user-123', 1, 20);

      expect(result.images).toHaveLength(0);
      expect(r2.presignGet).not.toHaveBeenCalled();
      expect(sqlCalls('FROM gallery_expiry_backups')).toHaveLength(0);
    });
  });

  test.each([false, true])(
    'guards the D1 image insert during cutover (fenced: %s)',
    async fenced => {
      const batch = vi
        .fn()
        .mockResolvedValueOnce([{ results: [{ total: 0 }] }, { results: [] }])
        .mockResolvedValueOnce([{ results: [{ id: 'd1-image' }] }]);
      const prepare = vi.fn((sql: string) => ({
        bind: (...values: unknown[]) => ({ sql, values }),
      }));
      const acquireWrite = vi.fn();
      const finishWrite = vi.fn();
      cloudflareContext.mockReturnValue({
        env: {
          APP_DB: { batch, prepare },
          CUTOVER_WRITE_LEASES: '1',
          CUTOVER_CONTROL: {
            getByName: () => ({
              status: async () => ({ fenced, authority: 'cloudflare', epoch: 2 }),
              acquireWrite,
              finishWrite,
            }),
          },
        },
      });

      const save = saveUploadedImage('user-123', Buffer.from([1, 2, 3]), 'image/png', {
        filename: 'uploaded.png',
        width: 10,
        height: 10,
      });

      if (fenced) {
        await expect(save).rejects.toThrow('Writes are temporarily paused');
        expect(acquireWrite).not.toHaveBeenCalled();
        expect(r2.put).not.toHaveBeenCalled();
        expect(batch).toHaveBeenCalledTimes(1);
        return;
      }
      expect((await save).image.id).toBe('d1-image');
      expect(acquireWrite).toHaveBeenCalledWith(
        expect.stringMatching(/^gallery-save:user-123\//),
        'cloudflare',
        2
      );
      expect(acquireWrite.mock.invocationCallOrder[0]).toBeLessThan(
        r2.put.mock.invocationCallOrder[0]
      );
      expect(finishWrite).toHaveBeenCalledWith(
        acquireWrite.mock.calls[0][0],
        'committed',
        'Gallery image saved d1-image'
      );
      expect(batch.mock.calls[1]?.[0][0]).toEqual({
        sql: expect.stringMatching(/INSERT INTO saved_images.*WHERE.*count\(\*\).*RETURNING/s),
        values: expect.arrayContaining(['user-123', GALLERY_LIMITS.free]),
      });
    }
  );

  describe('deleteImage', () => {
    test.each([undefined, 'gcs', 'legacy'])(
      'refuses an unsupported backend before storage mutation (%s)',
      async backend => {
        h.state.ownership = {
          id: 'img-1',
          storage_path: 'user-123/abc.png',
          storage_backend: backend,
        };
        await expect(deleteImage('user-123', 'img-1')).rejects.toThrow(/backend/);
        expect(r2.deleteObject).not.toHaveBeenCalled();
        expect(sqlCalls('DELETE FROM saved_images')).toHaveLength(0);
      }
    );

    test('does not report success when an R2 backend/path change prevents the guarded row delete', async () => {
      h.state.ownership = { id: 'img-1', storage_path: 'user-123/abc.png', storage_backend: 'r2' };
      h.state.deleteRows = [];
      await expect(deleteImage('user-123', 'img-1')).rejects.toThrow(/changed/);
      const [remove] = sqlCalls('DELETE FROM saved_images');
      expect(remove.sql).toContain("storage_backend = 'r2'");
      expect(remove.values).toEqual(['img-1', 'user-123', 'user-123/abc.png']);
    });

    test('should throw error if image not found or not owned by user', async () => {
      await expect(deleteImage('user-123', 'non-existent-img')).rejects.toThrow(
        /not found or you do not have permission/i
      );
      expect(r2.deleteObject).not.toHaveBeenCalled();
      expect(sqlCalls('DELETE FROM saved_images')).toHaveLength(0);
    });

    test('deletes the R2 object, confirms 404 with HEAD, then deletes the exact DB row', async () => {
      h.state.ownership = { id: 'img-1', storage_path: 'user-123/abc.png', storage_backend: 'r2' };
      r2.head.mockResolvedValue(new Response(null, { status: 404 }));

      await deleteImage('user-123', 'img-1');

      expect(r2.deleteObject).toHaveBeenCalledWith('miu-private', 'saved/user-123/abc.png');
      expect(r2.head).toHaveBeenCalledWith('miu-private', 'saved/user-123/abc.png');
      expect(sqlCalls('DELETE FROM saved_images')).toHaveLength(1);

      const deleteOrder = r2.deleteObject.mock.invocationCallOrder[0];
      const headOrder = r2.head.mock.invocationCallOrder[0];
      const dbOrder = database.batch.mock.invocationCallOrder.at(-1) as number;
      expect(deleteOrder).toBeLessThan(headOrder);
      expect(headOrder).toBeLessThan(dbOrder);
    });

    test('scopes the DB delete to the exact id and user', async () => {
      h.state.ownership = { id: 'img-1', storage_path: 'user-123/abc.png', storage_backend: 'r2' };

      await deleteImage('user-123', 'img-1');

      const [remove] = sqlCalls('DELETE FROM saved_images');
      expect(remove.sql).toMatch(/WHERE id = \? AND user_id = \?/);
      expect(remove.values.slice(0, 2)).toEqual(['img-1', 'user-123']);
    });

    test('keeps the DB row when the R2 delete fails', async () => {
      h.state.ownership = { id: 'img-1', storage_path: 'user-123/abc.png', storage_backend: 'r2' };
      r2.deleteObject.mockRejectedValue(new Error('r2 delete failed'));

      await expect(deleteImage('user-123', 'img-1')).rejects.toThrow();
      expect(sqlCalls('DELETE FROM saved_images')).toHaveLength(0);
    });

    test.each([200, 503])(
      'keeps the DB row when HEAD does not confirm deletion (%i)',
      async status => {
        h.state.ownership = {
          id: 'img-1',
          storage_path: 'user-123/abc.png',
          storage_backend: 'r2',
        };
        r2.head.mockResolvedValue(new Response(null, { status }));

        await expect(deleteImage('user-123', 'img-1')).rejects.toThrow();
        expect(sqlCalls('DELETE FROM saved_images')).toHaveLength(0);
      }
    );
  });

  describe('getUsage', () => {
    test('should return correct usage stats when tier is provided', async () => {
      const tier: GalleryTier = 'hobby';
      const result = await getUsage('user-123', tier);

      expect(result.current_count).toBeDefined();
      expect(result.max_allowed).toBe(GALLERY_LIMITS.hobby);
      expect(typeof result.can_save_more).toBe('boolean');
    });

    test('should indicate cannot save more when at limit', async () => {
      h.state.usageCount = GALLERY_LIMITS.free;
      const result = await getUsage('user-123', 'free');
      expect(result.max_allowed).toBe(GALLERY_LIMITS.free);
      expect(result.can_save_more).toBe(false);
    });

    test('should return free tier for users without active subscription', async () => {
      const result = await getUsage('user-123');
      expect(result.max_allowed).toBe(GALLERY_LIMITS.free);
      expect(typeof result.can_save_more).toBe('boolean');
    });

    test('derives the paid tier from an active subscription profile', async () => {
      h.state.profile = { subscription_status: 'active', subscription_tier: 'hobby' };
      const result = await getUsage('user-123');
      expect(result.max_allowed).toBe(GALLERY_LIMITS.hobby);
    });
  });
});
