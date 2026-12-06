import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import {
  createD1BlogPost,
  deleteD1BlogPost,
  listD1BlogPosts,
  readD1BlogPost,
  readD1PublishedBlogMetadata,
  readD1PublishedBlogSlugs,
  setD1BlogStatus,
  updateD1BlogPost,
} from '../../../server/cloudflare/blog-posts';

test('D1 blog workflows keep drafts private, preserve publication history and serialize image claims', async () => {
  const runtime = new Miniflare({
    modules: true,
    script: 'export default {}',
    d1Databases: ['APP_DB'],
  });
  try {
    const db = await runtime.getD1Database('APP_DB');
    const sql = await readFile(
      new URL('../../../d1/migrations/0038_blog_posts.sql', import.meta.url),
      'utf8'
    );
    await db.batch(
      sql
        .split(';')
        .map(item => item.trim())
        .filter(Boolean)
        .map(item => db.prepare(item))
    );
    const fixture = {
      title: 'Synthetic blog fixture title',
      description: 'Synthetic description for the blog preview.',
      content: 'Synthetic article text. '.repeat(7),
      author: 'Fixture Author',
      category: 'Preview',
      tags: ['preview', 'checks'],
      featured_image_url: 'https://assets.myimageupscaler.com/image/preview-qualification.webp',
      seo_title: 'Synthetic title for preview qualification',
    };
    const drafts = await Promise.allSettled(
      ['first-post', 'second-post'].map(slug =>
        createD1BlogPost(db, { ...fixture, slug }, '1 min read')
      )
    );
    assert.equal(drafts.filter(result => result.status === 'fulfilled').length, 1);
    const rejected = drafts.find(result => result.status === 'rejected');
    assert.match(String(rejected?.reason), /DUPLICATE_IMAGE/);
    const created = drafts.find(result => result.status === 'fulfilled');
    assert.ok(created);
    const slug = created.value.slug;
    assert.equal(created.value.status, 'draft');
    assert.equal(await readD1BlogPost(db, slug, true), null);
    assert.deepEqual(await readD1PublishedBlogSlugs(db), []);
    assert.deepEqual(await readD1PublishedBlogMetadata(db), []);
    assert.deepEqual((await readD1BlogPost(db, slug))?.tags, fixture.tags);
    await assert.rejects(
      createD1BlogPost(db, { ...fixture, featured_image_url: undefined, slug }, '1 min read'),
      /DUPLICATE_SLUG/
    );
    await assert.rejects(
      updateD1BlogPost(db, 'missing-post', { title: 'Missing fixture' }),
      /NOT_FOUND/
    );

    const changed = await updateD1BlogPost(db, slug, {
      tags: ['updated'],
      title: 'Updated synthetic title',
    });
    assert.equal(changed.id, created.value.id);
    assert.deepEqual(changed.tags, ['updated']);
    const published = await setD1BlogStatus(db, slug, 'published');
    assert.ok(published.published_at);
    const repeated = await setD1BlogStatus(db, slug, 'published');
    assert.equal(repeated.published_at, published.published_at);
    assert.equal(repeated.updated_at, published.updated_at);
    assert.equal((await readD1BlogPost(db, slug, true))?.seo_title, fixture.seo_title);
    assert.deepEqual(await readD1PublishedBlogSlugs(db), [slug]);
    assert.deepEqual(
      (await readD1PublishedBlogMetadata(db)).map(row => row.slug),
      [slug]
    );
    const page = await listD1BlogPosts(db, {
      status: 'published',
      category: 'Preview',
      tag: 'updated',
      limit: 1,
      offset: 0,
      sort: 'published_at',
      order: 'desc',
    });
    assert.equal(page.posts[0].slug, slug);
    assert.equal(page.total, 1);
    assert.equal(page.hasMore, false);

    const unpublished = await setD1BlogStatus(db, slug, 'draft');
    assert.equal(unpublished.published_at, published.published_at);
    assert.equal(await readD1BlogPost(db, slug, true), null);
    await deleteD1BlogPost(db, slug);
    assert.equal(await readD1BlogPost(db, slug), null);
  } finally {
    await runtime.dispose();
  }
});
