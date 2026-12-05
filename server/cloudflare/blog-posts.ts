import type {
  IBlogPost,
  IBlogPostMeta,
  IBlogStatus,
  ICreateBlogPostInput,
  IListBlogPostsQuery,
  IUpdateBlogPostInput,
} from '@shared/validation/blog.schema';
import type { IAccountDatabase } from './account-database';

type StoredBlogPost = Omit<IBlogPost, 'tags'> & { tags: string };
type BlogUpdate = IUpdateBlogPostInput & { reading_time?: string };

function decodeBlogPost(value: unknown): IBlogPost {
  const post = value as StoredBlogPost;
  return { ...post, tags: JSON.parse(post.tags) };
}

export async function readD1BlogPost(
  db: IAccountDatabase,
  slug: string,
  publishedOnly = false
): Promise<IBlogPost | null> {
  const [query] = await db.batch([
    db
      .prepare(
        `SELECT * FROM blog_posts WHERE slug = ?${publishedOnly ? " AND status = 'published'" : ''}`
      )
      .bind(slug),
  ]);
  return query.results.length ? decodeBlogPost(query.results[0]) : null;
}

export async function readD1PublishedBlogMetadata(db: IAccountDatabase): Promise<IBlogPostMeta[]> {
  const [query] = await db.batch([
    db.prepare(`SELECT slug, title, description, published_at, created_at, author, category,
      tags, featured_image_url, reading_time FROM blog_posts
      WHERE status = 'published' ORDER BY published_at DESC, slug`),
  ]);
  return query.results.map(value => {
    const row = decodeBlogPost(value);
    return {
      slug: row.slug,
      title: row.title,
      description: row.description,
      date: row.published_at || row.created_at,
      author: row.author,
      category: row.category,
      tags: row.tags,
      image: row.featured_image_url,
      readingTime: row.reading_time || '5 min read',
    };
  });
}

export async function readD1PublishedBlogSlugs(db: IAccountDatabase): Promise<string[]> {
  const [query] = await db.batch([
    db.prepare("SELECT slug FROM blog_posts WHERE status = 'published'"),
  ]);
  return (query.results as { slug: string }[]).map(row => row.slug);
}

export async function listD1BlogPosts(
  db: IAccountDatabase,
  query: IListBlogPostsQuery
): Promise<{ posts: IBlogPost[]; total: number; hasMore: boolean }> {
  const filters: string[] = [];
  const values: string[] = [];
  if (query.status) {
    filters.push('status = ?');
    values.push(query.status);
  }
  if (query.category) {
    filters.push('category = ?');
    values.push(query.category);
  }
  if (query.tag) {
    filters.push('EXISTS (SELECT 1 FROM json_each(blog_posts.tags) WHERE value = ?)');
    values.push(query.tag);
  }
  const where = filters.length ? 'WHERE ' + filters.join(' AND ') : '';
  const sort = ['created_at', 'updated_at', 'published_at', 'title'].includes(query.sort)
    ? query.sort
    : 'created_at';
  const direction = query.order === 'asc' ? 'ASC NULLS LAST' : 'DESC NULLS FIRST';
  const [page, count] = await db.batch([
    db
      .prepare(
        `SELECT * FROM blog_posts ${where} ORDER BY ${sort} ${direction}, slug LIMIT ? OFFSET ?`
      )
      .bind(...values, query.limit, query.offset),
    db.prepare(`SELECT count(*) AS total FROM blog_posts ${where}`).bind(...values),
  ]);
  const { total } = count.results[0] as { total: number };
  return {
    posts: page.results.map(decodeBlogPost),
    total,
    hasMore: total > query.offset + query.limit,
  };
}

const imageConflict = `SELECT slug FROM blog_posts WHERE featured_image_url = ? AND (? IS NULL OR slug <> ?) LIMIT 1`;

function mutationResult(written: unknown, conflict: unknown, fallback: string): IBlogPost {
  if (written) return decodeBlogPost(written);
  if (conflict) {
    const { slug } = conflict as { slug: string };
    throw new Error(
      `DUPLICATE_IMAGE: This featured image is already used by post "${slug}". Each post must have a unique featured image.`
    );
  }
  throw new Error(fallback);
}

export async function createD1BlogPost(
  db: IAccountDatabase,
  input: ICreateBlogPostInput,
  readingTime: string
): Promise<IBlogPost> {
  const image = input.featured_image_url || null;
  const [created, conflicts] = await db.batch([
    db
      .prepare(
        `INSERT INTO blog_posts (id, slug, title, description, content, author, category, tags,
        featured_image_url, featured_image_alt, seo_title, seo_description, reading_time)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE NOT EXISTS (${imageConflict})
      ON CONFLICT(slug) DO NOTHING RETURNING *`
      )
      .bind(
        crypto.randomUUID(),
        input.slug,
        input.title,
        input.description,
        input.content,
        input.author,
        input.category,
        JSON.stringify(input.tags),
        image,
        input.featured_image_alt ?? null,
        input.seo_title ?? null,
        input.seo_description ?? null,
        readingTime,
        image,
        null,
        null
      ),
    db.prepare(imageConflict).bind(image, null, null),
  ]);
  return mutationResult(
    created.results[0],
    conflicts.results[0],
    'DUPLICATE_SLUG: A post with this slug already exists'
  );
}

export async function updateD1BlogPost(
  db: IAccountDatabase,
  slug: string,
  input: BlogUpdate
): Promise<IBlogPost> {
  const fields = [
    'title',
    'description',
    'content',
    'author',
    'category',
    'tags',
    'featured_image_url',
    'featured_image_alt',
    'seo_title',
    'seo_description',
    'reading_time',
  ] as const;
  const updates = fields.filter(field => input[field] !== undefined);
  const values = updates.map(field => {
    const value = input[field];
    return Array.isArray(value) ? JSON.stringify(value) : (value ?? null);
  });
  const assignments = [...updates.map(field => field + ' = ?'), 'updated_at = ?'].join(', ');
  const image = input.featured_image_url || null;
  const [updated, conflicts] = await db.batch([
    db
      .prepare(
        `UPDATE blog_posts SET ${assignments} WHERE slug = ? AND NOT EXISTS (${imageConflict}) RETURNING *`
      )
      .bind(...values, new Date().toISOString(), slug, image, slug, slug),
    db.prepare(imageConflict).bind(image, slug, slug),
  ]);
  return mutationResult(updated.results[0], conflicts.results[0], 'NOT_FOUND: Post not found');
}

export async function setD1BlogStatus(
  db: IAccountDatabase,
  slug: string,
  status: IBlogStatus
): Promise<IBlogPost> {
  const now = new Date().toISOString();
  const [updated] = await db.batch([
    db
      .prepare(
        `UPDATE blog_posts SET status = ?,
      updated_at = CASE WHEN status <> ? THEN ? ELSE updated_at END,
      published_at = CASE WHEN ? = 'published' AND status <> 'published' THEN ? ELSE published_at END
      WHERE slug = ? RETURNING *`
      )
      .bind(status, status, now, status, now, slug),
  ]);
  return mutationResult(updated.results[0], undefined, 'NOT_FOUND: Post not found');
}

export async function deleteD1BlogPost(db: IAccountDatabase, slug: string): Promise<void> {
  await db.batch([db.prepare('DELETE FROM blog_posts WHERE slug = ?').bind(slug)]);
}
