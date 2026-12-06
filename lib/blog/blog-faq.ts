export interface IBlogFaqItem {
  question: string;
  answer: string;
}

export interface IBlogFaqPostInput {
  title: string;
  description: string;
  category: string;
  tags?: string[];
}

export interface IBlogFaqJsonLd {
  '@context': 'https://schema.org';
  '@type': 'FAQPage';
  mainEntity: {
    '@type': 'Question';
    name: string;
    acceptedAnswer: {
      '@type': 'Answer';
      text: string;
    };
  }[];
}

type BlogFaqIntent = 'how-to' | 'comparison' | 'requirements' | 'why' | 'general';

function cleanTopicFromTitle(title: string): string {
  return (
    title
      .replace(/\bcomplete guide\b/gi, '')
      .replace(/\bguide\b/gi, '')
      .replace(/\btested\s*&?\s*compared\b/gi, '')
      .replace(/\btested\b/gi, '')
      .replace(/\bcompared\b/gi, '')
      .replace(/\bcomparison\b/gi, '')
      .replace(/\bfor\s+perfect\b.*$/gi, '')
      .replace(/\bfor\s+20\d{2}\b/gi, '')
      .replace(/\b20\d{2}\b/g, '')
      .replace(/^how to\s+/i, '')
      .replace(/^best\s+/i, '')
      .replace(/\bno watermark\b/gi, 'with no watermark')
      .replace(/\s*[:|-]\s*/g, ' ')
      // Year asides survive the year removal as empty brackets: "[2026]" -> "[]".
      .replace(/[[(]\s*\d{0,4}\s*[\])]/g, ' ')
      // Em/en dashes are title separators, never part of the FAQ topic.
      .replace(/[—–]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      // Dangling separators/punctuation left by the removals above.
      .replace(/[\s\-,;:|.!?]+$/, '')
  );
}

function getCategoryContext(category: string): string {
  const normalizedCategory = category.toLowerCase();

  if (normalizedCategory.includes('e-commerce')) {
    return 'product photos, marketplace requirements, label readability, and consistent catalog output';
  }

  if (normalizedCategory.includes('tips')) {
    return 'quick quality fixes, platform requirements, and practical image preparation choices';
  }

  return 'source image quality, upscale settings, output dimensions, and final visual inspection';
}

function sentenceCaseTopic(topic: string): string {
  const preserveWords = new Set([
    'AI',
    'API',
    'DPI',
    'HEIC',
    'JPEG',
    'PNG',
    'WebP',
    'DALL-E',
    '4K',
    '8K',
  ]);

  return topic
    .split(' ')
    .map(word => {
      const cleanWord = word.replace(/^[^\w]+|[^\w]+$/g, '');
      if (preserveWords.has(cleanWord) || /^[A-Z0-9-]{2,}$/.test(cleanWord)) return word;
      return word.toLowerCase();
    })
    .join(' ');
}

function getFaqIntent(title: string, category: string): BlogFaqIntent {
  const normalized = `${title} ${category}`.toLowerCase();

  if (/^how to\b/.test(normalized)) return 'how-to';
  if (/^why\b/.test(normalized)) return 'why';
  if (/\b(best|top|compare|comparison|compared|tools?|upscalers?)\b/.test(normalized)) {
    return 'comparison';
  }
  if (/\b(size|sizes|requirements?|dpi|resolution|print|format)\b/.test(normalized)) {
    return 'requirements';
  }

  return 'general';
}

function getPrimaryQuestion(intent: BlogFaqIntent, topic: string): string {
  const lowerTopic = sentenceCaseTopic(topic);

  if (intent === 'how-to') return `How do I ${lowerTopic}?`;
  if (intent === 'why') return `${lowerTopic.charAt(0).toUpperCase()}${lowerTopic.slice(1)}?`;
  if (intent === 'comparison') return `How do I choose the right ${lowerTopic}?`;
  if (intent === 'requirements') return `What should I know about ${lowerTopic}?`;

  return `What should I know about ${lowerTopic}?`;
}

function getPrimaryAnswer(intent: BlogFaqIntent, post: IBlogFaqPostInput): string {
  if (intent === 'comparison') {
    return `${post.description} Compare tools by output sharpness, watermark policy, signup requirements, file limits, export quality, and whether the result holds up when inspected at 100%.`;
  }

  if (intent === 'requirements') {
    return `${post.description} Start by confirming the target size, format, and platform requirements, then upscale only as much as needed to meet that target without introducing artifacts.`;
  }

  if (intent === 'why') {
    return `${post.description} The practical fix is to identify the source problem first, then use the smallest workflow that addresses it without over-processing the image.`;
  }

  return `${post.description} Start with the highest-quality source file available, choose the smallest upscale factor that meets your target size, and inspect the result at 100% before publishing or printing.`;
}

export function buildFallbackBlogFaq(post: IBlogFaqPostInput): IBlogFaqItem[] {
  const topic = cleanTopicFromTitle(post.title) || post.title;
  const intent = getFaqIntent(post.title, post.category);
  const categoryContext = getCategoryContext(post.category);
  const tagContext = post.tags?.slice(0, 3).join(', ');
  const topicContext = tagContext
    ? `${categoryContext}, especially ${tagContext}`
    : categoryContext;

  return [
    {
      question: getPrimaryQuestion(intent, topic),
      answer: getPrimaryAnswer(intent, post),
    },
    {
      question: `When should I use AI upscaling for this workflow?`,
      answer: `Use AI upscaling when the original image is too small for the target use case but still has enough detail to guide the model. For ${post.category.toLowerCase()} work, pay closest attention to ${topicContext}.`,
    },
    {
      question: `How do I avoid losing quality after upscaling?`,
      answer:
        'Upscale once from the best original, avoid repeated compression, keep important text and edges sharp, and export in a format that matches the final use. If the output shows halos, smeared texture, or distorted text, reduce the upscale factor or use a cleaner source image.',
    },
  ];
}

export function buildFaqJsonLd(items: IBlogFaqItem[]): IBlogFaqJsonLd {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: items.map(item => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: {
        '@type': 'Answer',
        text: item.answer,
      },
    })),
  };
}

// =============================================================================
// BODY FAQ EXTRACTION (markdown that the post page visibly renders)
// =============================================================================

/** H2 that opens a FAQ section; also used to detect an existing body FAQ. */
const FAQ_HEADING_RE = /^##\s+.*(faq|fragen|questions|häufig|frequently)/im;
const H2_RE = /^##\s+/;
const QUESTION_HEADING_RE = /^#{3,4}\s+(.+)/;
const BOLD_QUESTION_RE = /^\*\*([^*]+\?)\*\*(?:\s+(.*))?$/;

/** True when markdown already contains a FAQ section heading. */
export function hasFaqSection(content: string): boolean {
  return FAQ_HEADING_RE.test(content);
}

function cleanAnswerLine(line: string): string {
  return line
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*/g, '')
    .replace(/\*/g, '')
    .trim();
}

interface IParsedFaqQuestion {
  question: string;
  inlineAnswer?: string;
}

function parseQuestionLine(line: string): IParsedFaqQuestion | null {
  const headingMatch = line.match(QUESTION_HEADING_RE);
  if (headingMatch) return { question: headingMatch[1]!.trim() };

  // Line-opening bold questions (with optional same-line answer): emphasis mid-line stays answer text.
  const boldMatch = line.match(BOLD_QUESTION_RE);
  if (boldMatch) {
    const inlineAnswer = boldMatch[2]?.trim();
    return {
      question: boldMatch[1]!.trim(),
      inlineAnswer: inlineAnswer || undefined,
    };
  }

  return null;
}

/**
 * Extract FAQ Q&A pairs from markdown content.
 * Parses H3/H4 headings and line-opening bold questions under any H2 section whose
 * title contains "faq", "fragen", "questions", or "häufig".
 * Returns null if no FAQ section is found.
 */
export function extractFaqSchema(content: string): IBlogFaqJsonLd | null {
  const faqs: IBlogFaqItem[] = [];
  let inFaqSection = false;
  let currentQuestion: string | null = null;
  let currentAnswerLines: string[] = [];

  const flush = () => {
    if (currentQuestion && currentAnswerLines.length > 0) {
      faqs.push({ question: currentQuestion, answer: currentAnswerLines.join(' ').trim() });
    }
    currentQuestion = null;
    currentAnswerLines = [];
  };

  for (const line of content.split('\n')) {
    if (H2_RE.test(line)) {
      flush();
      inFaqSection = FAQ_HEADING_RE.test(line);
      continue;
    }

    if (!inFaqSection) continue;

    const parsed = parseQuestionLine(line);
    if (parsed) {
      flush();
      currentQuestion = parsed.question;
      if (parsed.inlineAnswer) {
        const cleanInline = cleanAnswerLine(parsed.inlineAnswer);
        if (cleanInline) currentAnswerLines.push(cleanInline);
      }
      continue;
    }

    if (currentQuestion) {
      const cleanLine = cleanAnswerLine(line);
      if (cleanLine) currentAnswerLines.push(cleanLine);
    }
  }

  flush();

  if (faqs.length === 0) return null;

  return buildFaqJsonLd(faqs);
}

export interface IBlogFaqTemplateInput extends IBlogFaqPostInput {
  content: string;
}

export interface IBlogFaqTemplate {
  /** FAQPage JSON-LD, or null when the page renders no Q&A pair. */
  jsonLd: IBlogFaqJsonLd | null;
  /** Generated Q&A used by the template's own FAQ section. */
  fallbackItems: IBlogFaqItem[];
  /** True only when the template renders the generated FAQ section. */
  renderFallbackSection: boolean;
}

/**
 * Decide what FAQ output a blog post renders.
 *
 * A FAQ heading in the markdown already renders its own section, so the template
 * must not add a second one. Google also requires FAQPage JSON-LD to describe
 * Q&As that are visibly rendered, so a body FAQ with no extractable Q&A emits no
 * structured data at all instead of an empty FAQPage.
 */
export function buildBlogFaqTemplate(post: IBlogFaqTemplateInput): IBlogFaqTemplate {
  const extractedJsonLd = extractFaqSchema(post.content);

  if (hasFaqSection(post.content)) {
    return { jsonLd: extractedJsonLd, fallbackItems: [], renderFallbackSection: false };
  }

  const fallbackItems = buildFallbackBlogFaq(post);

  return {
    jsonLd: buildFaqJsonLd(fallbackItems),
    fallbackItems,
    renderFallbackSection: true,
  };
}
