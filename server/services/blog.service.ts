import { supabaseAdmin } from '../supabase/supabaseAdmin';
import { configuredApplicationDatabase } from '@server/cloudflare/account-database';
import {
  createD1BlogPost,
  deleteD1BlogPost,
  listD1BlogPosts,
  readD1BlogPost,
  readD1PublishedBlogMetadata,
  readD1PublishedBlogSlugs,
  setD1BlogStatus,
  updateD1BlogPost,
} from '@server/cloudflare/blog-posts';
import { serverEnv } from '@shared/config/env';
import { BLOCKED_BLOG_SLUGS } from '@shared/constants/blocked-blog-slugs';
import type {
  IBlogPost,
  IBlogPostMeta,
  ICreateBlogPostInput,
  IUpdateBlogPostInput,
  IListBlogPostsQuery,
} from '@shared/validation/blog.schema';

// Import pre-compiled blog data for edge compatibility
// This JSON is generated at build time from MDX files
import blogDataRaw from '@/content/blog-data.json';

interface IStaticBlogPost {
  slug: string;
  title: string;
  description: string;
  date: string;
  author: string;
  category: string;
  tags: string[];
  image?: string;
  readingTime: string;
  content: string;
}

const blogData = blogDataRaw as { posts: IStaticBlogPost[] };

// =============================================================================
// STATIC JSON READING FUNCTIONS (Edge-compatible)
// =============================================================================

/**
 * Get all blog posts from pre-compiled JSON
 * Edge-compatible - no filesystem access
 */
function getPostsFromStaticData(): IBlogPostMeta[] {
  return blogData.posts.map(post => ({
    slug: post.slug,
    title: post.title,
    description: post.description,
    date: post.date,
    author: post.author,
    category: post.category,
    tags: post.tags,
    image: post.image,
    readingTime: post.readingTime,
  }));
}

/**
 * Get a single blog post from pre-compiled JSON
 * Edge-compatible - no filesystem access
 */
function getPostFromStaticData(slug: string): (IBlogPostMeta & { content: string }) | null {
  const post = blogData.posts.find(p => p.slug === slug);
  if (!post) return null;

  return {
    slug: post.slug,
    title: post.title,
    description: post.description,
    date: post.date,
    author: post.author,
    category: post.category,
    tags: post.tags,
    image: post.image,
    readingTime: post.readingTime,
    content: post.content,
  };
}

/**
 * Get all slugs from pre-compiled JSON
 * Edge-compatible - no filesystem access
 */
function getStaticDataSlugs(): string[] {
  return blogData.posts.map(p => p.slug);
}

// =============================================================================
// DATABASE FUNCTIONS
// =============================================================================

/**
 * Get blog posts from Supabase database
 */
async function getPostsFromDatabase(): Promise<IBlogPostMeta[]> {
  try {
    const database = configuredApplicationDatabase('BLOG_POSTS_ON_D1');
    if (database) return await readD1PublishedBlogMetadata(database);
    const { data, error } = await supabaseAdmin
      .from('blog_posts')
      .select(
        'slug, title, description, published_at, created_at, updated_at, author, category, tags, featured_image_url, reading_time'
      )
      .eq('status', 'published')
      .order('published_at', { ascending: false });

    if (error) {
      if (error.code === 'PGRST205') {
        return [];
      }
      throw error;
    }

    return (data || []).map(post => ({
      slug: post.slug,
      title: post.title,
      description: post.description,
      date: post.published_at || post.created_at,
      // Real edit timestamp for sitemap lastmod and dateModified signals
      updatedAt: post.updated_at || undefined,
      author: post.author,
      category: post.category,
      tags: post.tags || [],
      image: post.featured_image_url,
      readingTime: post.reading_time || '5 min read',
    }));
  } catch (error) {
    console.error('Error fetching posts from database:', error);
    return [];
  }
}

/**
 * Get a single blog post from database by slug
 */
async function getPostFromDatabase(slug: string): Promise<IBlogPost | null> {
  try {
    const database = configuredApplicationDatabase('BLOG_POSTS_ON_D1');
    if (database) {
      const post = await readD1BlogPost(database, slug, true);
      return post ? _addComputedProperties(post) : null;
    }
    const { data, error } = await supabaseAdmin
      .from('blog_posts')
      .select('*')
      .eq('slug', slug)
      .eq('status', 'published')
      .single();

    if (error) {
      if (error.code === 'PGRST116' || error.code === 'PGRST205') {
        return null;
      }
      throw error;
    }

    // Map database fields to frontend-compatible format
    return {
      ...data,
      date: data.published_at || data.created_at,
      image: data.featured_image_url,
      readingTime: data.reading_time,
    } as IBlogPost;
  } catch (error) {
    console.error('Error fetching post from database:', error);
    return null;
  }
}

/**
 * Get all database slugs
 */
async function getDatabaseSlugs(): Promise<string[]> {
  try {
    const database = configuredApplicationDatabase('BLOG_POSTS_ON_D1');
    if (database) return await readD1PublishedBlogSlugs(database);
    if (!serverEnv.SUPABASE_SERVICE_ROLE_KEY) {
      throw new Error(
        'SUPABASE_SERVICE_ROLE_KEY is required to load the published database blog inventory'
      );
    }

    const { data, error } = await supabaseAdmin
      .from('blog_posts')
      .select('slug')
      .eq('status', 'published');

    if (error) {
      throw new Error(
        `Supabase published blog inventory query failed (${error.code ?? 'unknown'}): ${error.message ?? 'unknown database error'}`
      );
    }

    return (data || []).map(p => p.slug);
  } catch (error) {
    throw new Error(
      `Published blog inventory unavailable: could not load published slugs from blog_posts. ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    );
  }
}

// =============================================================================
// CRUD OPERATIONS (for API routes)
// =============================================================================

/**
 * Add frontend-compatible computed properties to a blog post
 * @deprecated Currently unused but kept for potential future use
 */

export function _addComputedProperties<T extends Record<string, unknown>>(
  post: T
): T & {
  date?: string;
  image?: string;
  readingTime?: string;
} {
  return {
    ...post,
    date: (post.published_at || post.created_at) as string | undefined,
    image: post.featured_image_url as string | undefined,
    readingTime: post.reading_time as string | undefined,
  };
}

/**
 * Check if a featured image URL is already used by another blog post.
 * Throws if duplicate found (excluding the post being updated via excludeSlug).
 */
async function assertUniqueFeaturedImage(
  imageUrl: string | undefined | null,
  excludeSlug?: string
): Promise<void> {
  if (!imageUrl) return;

  let query = supabaseAdmin
    .from('blog_posts')
    .select('slug')
    .eq('featured_image_url', imageUrl)
    .limit(1);

  if (excludeSlug) {
    query = query.neq('slug', excludeSlug);
  }

  const { data } = await query;

  if (data && data.length > 0) {
    throw new Error(
      `DUPLICATE_IMAGE: This featured image is already used by post "${data[0].slug}". Each post must have a unique featured image.`
    );
  }
}

/**
 * Create a new blog post
 */
export async function createBlogPost(input: ICreateBlogPostInput): Promise<IBlogPost> {
  const readingTime = calculateReadingTime(input.content);
  const database = configuredApplicationDatabase('BLOG_POSTS_ON_D1');
  if (database) return createD1BlogPost(database, input, readingTime);

  await assertUniqueFeaturedImage(input.featured_image_url);

  const { data, error } = await supabaseAdmin
    .from('blog_posts')
    .insert({
      slug: input.slug,
      title: input.title,
      description: input.description,
      content: input.content,
      author: input.author,
      category: input.category,
      tags: input.tags,
      featured_image_url: input.featured_image_url,
      featured_image_alt: input.featured_image_alt,
      seo_title: input.seo_title,
      seo_description: input.seo_description,
      reading_time: readingTime,
      status: 'draft',
    })
    .select()
    .single();

  if (error) {
    if (error.code === '23505') {
      throw new Error('DUPLICATE_SLUG: A post with this slug already exists');
    }
    throw error;
  }

  return data as IBlogPost;
}

/**
 * Update an existing blog post
 */
export async function updateBlogPost(
  slug: string,
  input: IUpdateBlogPostInput
): Promise<IBlogPost> {
  const updateData = {
    ...input,
    ...(input.content && { reading_time: calculateReadingTime(input.content) }),
  };
  const database = configuredApplicationDatabase('BLOG_POSTS_ON_D1');
  if (database) return updateD1BlogPost(database, slug, updateData);
  await assertUniqueFeaturedImage(input.featured_image_url, slug);

  const { data, error } = await supabaseAdmin
    .from('blog_posts')
    .update(updateData)
    .eq('slug', slug)
    .select()
    .single();

  if (error) {
    if (error.code === 'PGRST116') {
      throw new Error('NOT_FOUND: Post not found');
    }
    throw error;
  }

  return data as IBlogPost;
}

/**
 * Get a blog post by slug (any status)
 */
export async function getBlogPostBySlug(slug: string): Promise<IBlogPost | null> {
  const database = configuredApplicationDatabase('BLOG_POSTS_ON_D1');
  if (database) return readD1BlogPost(database, slug);
  const { data, error } = await supabaseAdmin
    .from('blog_posts')
    .select('*')
    .eq('slug', slug)
    .single();

  if (error) {
    if (error.code === 'PGRST116') {
      return null;
    }
    throw error;
  }

  return data as IBlogPost;
}

/**
 * List blog posts with filters and pagination
 */
export async function listBlogPosts(query: IListBlogPostsQuery): Promise<{
  posts: IBlogPost[];
  total: number;
  hasMore: boolean;
}> {
  const database = configuredApplicationDatabase('BLOG_POSTS_ON_D1');
  if (database) return listD1BlogPosts(database, query);
  let dbQuery = supabaseAdmin.from('blog_posts').select('*', { count: 'exact' });

  if (query.status) {
    dbQuery = dbQuery.eq('status', query.status);
  }
  if (query.category) {
    dbQuery = dbQuery.eq('category', query.category);
  }
  if (query.tag) {
    dbQuery = dbQuery.contains('tags', [query.tag]);
  }

  dbQuery = dbQuery.order(query.sort, { ascending: query.order === 'asc' });
  dbQuery = dbQuery.range(query.offset, query.offset + query.limit - 1);

  const { data, error, count } = await dbQuery;

  if (error) throw error;

  return {
    posts: (data || []) as IBlogPost[],
    total: count || 0,
    hasMore: (count || 0) > query.offset + query.limit,
  };
}

/**
 * Delete a blog post by slug
 */
export async function deleteBlogPost(slug: string): Promise<void> {
  const database = configuredApplicationDatabase('BLOG_POSTS_ON_D1');
  if (database) return deleteD1BlogPost(database, slug);
  const { error } = await supabaseAdmin.from('blog_posts').delete().eq('slug', slug);

  if (error) {
    throw error;
  }
}

/**
 * Publish a draft blog post
 */
export async function publishBlogPost(slug: string): Promise<IBlogPost> {
  const database = configuredApplicationDatabase('BLOG_POSTS_ON_D1');
  if (database) return setD1BlogStatus(database, slug, 'published');
  const { data, error } = await supabaseAdmin
    .from('blog_posts')
    .update({
      status: 'published',
      published_at: new Date().toISOString(),
    })
    .eq('slug', slug)
    .select()
    .single();

  if (error) {
    if (error.code === 'PGRST116') {
      throw new Error('NOT_FOUND: Post not found');
    }
    throw error;
  }

  return data as IBlogPost;
}

/**
 * Unpublish a blog post (revert to draft)
 * Note: published_at is preserved for historical tracking
 */
export async function unpublishBlogPost(slug: string): Promise<IBlogPost> {
  const database = configuredApplicationDatabase('BLOG_POSTS_ON_D1');
  if (database) return setD1BlogStatus(database, slug, 'draft');
  const { data, error } = await supabaseAdmin
    .from('blog_posts')
    .update({
      status: 'draft',
      // Note: published_at is intentionally preserved for history tracking
    })
    .eq('slug', slug)
    .select()
    .single();

  if (error) {
    if (error.code === 'PGRST116') {
      throw new Error('NOT_FOUND: Post not found');
    }
    throw error;
  }

  return data as IBlogPost;
}

// =============================================================================
// PUBLIC-FACING FUNCTIONS (Hybrid: Static JSON + Database)
// =============================================================================

/**
 * Get all published posts from both static data and database
 * Static posts (from blog-data.json) take precedence over database posts with the same slug
 */
export async function getAllPublishedPosts(): Promise<IBlogPostMeta[]> {
  const [staticPosts, dbPosts] = await Promise.all([
    Promise.resolve(getPostsFromStaticData()),
    getPostsFromDatabase(),
  ]);

  // Deduplicate by slug (static posts take precedence)
  const postsMap = new Map<string, IBlogPostMeta>();

  for (const post of staticPosts) {
    postsMap.set(post.slug, post);
  }

  for (const post of dbPosts) {
    if (!postsMap.has(post.slug)) {
      postsMap.set(post.slug, post);
    }
  }

  // Keep redirected, noindex and otherwise blocked posts out of every list surface
  // (blog index, category/tag lists, related posts). Single-post reads bypass this.
  // Sort by date (newest first)
  return Array.from(postsMap.values())
    .filter(post => !BLOCKED_BLOG_SLUGS.has(post.slug))
    .sort((a, b) => {
      const dateA = new Date(a.date).getTime();
      const dateB = new Date(b.date).getTime();
      return dateB - dateA;
    });
}

/**
 * Get single published post by slug
 * Checks static data first, then database
 */
export async function getPublishedPostBySlug(slug: string): Promise<IBlogPost | null> {
  // Check static data first
  const staticPost = getPostFromStaticData(slug);
  if (staticPost) {
    return staticPost as IBlogPost;
  }

  // Check database
  return getPostFromDatabase(slug);
}

/**
 * Get all published slugs, failing closed when the database inventory cannot be
 * loaded. Use this for SEO audits and validators, where a silently short
 * inventory would report success while skipping URLs.
 */
export async function getAllPublishedSlugsStrict(): Promise<string[]> {
  const [staticSlugs, dbSlugs] = await Promise.all([
    Promise.resolve(getStaticDataSlugs()),
    getDatabaseSlugs(),
  ]);

  // Combine and deduplicate
  const allSlugs = new Set([...staticSlugs, ...dbSlugs]);
  return Array.from(allSlugs);
}

/**
 * Get all published slugs for static generation
 * Combines slugs from both static data and database
 *
 * Degrades to the static inventory when the database is unreachable so a build
 * without database credentials still renders the MDX posts.
 */
export async function getAllPublishedSlugs(): Promise<string[]> {
  try {
    return await getAllPublishedSlugsStrict();
  } catch (error) {
    console.error(
      `Falling back to the static blog inventory for static generation: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return getStaticDataSlugs();
  }
}

/**
 * Get posts by category (from both MDX and database)
 */
export async function getPostsByCategory(category: string): Promise<IBlogPostMeta[]> {
  const allPosts = await getAllPublishedPosts();
  return allPosts.filter(post => post.category === category);
}

/**
 * Get posts by tag (from both MDX and database)
 */
export async function getPostsByTag(tag: string): Promise<IBlogPostMeta[]> {
  const allPosts = await getAllPublishedPosts();
  return allPosts.filter(post => post.tags.includes(tag));
}

/**
 * Get all unique categories
 */
export async function getAllCategories(): Promise<string[]> {
  const allPosts = await getAllPublishedPosts();
  const categories = new Set(allPosts.map(post => post.category));
  return Array.from(categories).sort();
}

/**
 * Get all unique tags
 */
export async function getAllTags(): Promise<string[]> {
  const allPosts = await getAllPublishedPosts();
  const tagSet = new Set<string>();
  allPosts.forEach(post => {
    post.tags.forEach(tag => tagSet.add(tag));
  });
  return Array.from(tagSet).sort();
}

/**
 * Get multiple posts by slugs
 */
export async function getPostsBySlugs(slugs: string[]): Promise<IBlogPostMeta[]> {
  const allPosts = await getAllPublishedPosts();
  const slugsSet = new Set(slugs);
  return allPosts.filter(post => slugsSet.has(post.slug));
}

// =============================================================================
// UTILITIES
// =============================================================================

/**
 * Calculate reading time from markdown content
 */
export function calculateReadingTime(content: string): string {
  const wordsPerMinute = 200;
  const wordCount = content.split(/\s+/).length;
  const minutes = Math.ceil(wordCount / wordsPerMinute);
  return `${minutes} min read`;
}

/**
 * Check if a slug exists (in static data or database)
 */
export async function slugExists(slug: string): Promise<boolean> {
  // Check static data
  const staticSlugs = getStaticDataSlugs();
  if (staticSlugs.includes(slug)) {
    return true;
  }

  // Check database
  const database = configuredApplicationDatabase('BLOG_POSTS_ON_D1');
  if (database) return (await readD1BlogPost(database, slug)) !== null;
  const { data, error } = await supabaseAdmin
    .from('blog_posts')
    .select('slug')
    .eq('slug', slug)
    .limit(1)
    .single();

  if (error?.code === 'PGRST116') return false;
  if (error) throw error;

  return !!data;
}
