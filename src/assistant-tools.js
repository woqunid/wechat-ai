import { z } from 'zod';
import { ArticleSchema, WritingProfileSchema } from './core.js';

const text = max => z.string().trim().min(1).max(max);
export const AssistRequestSchema = z.object({ task: z.enum(['outline', 'headlines', 'proofread']), topic: z.string().max(64).default(''), source: z.string().max(30_000).default(''), article: ArticleSchema.optional(), writingProfile: WritingProfileSchema.optional() });
export const AssistResponseSchemas = {
  outline: z.object({ title: text(64), sections: z.array(z.object({ heading: text(40), points: z.array(text(200)).min(1).max(5) })).min(2).max(8) }),
  headlines: z.object({ titles: z.array(text(64)).min(3).max(5), summaries: z.array(text(120)).min(2).max(3) }),
  proofread: z.object({ issues: z.array(z.object({ text: text(200), suggestion: text(300), reason: text(200), kind: z.enum(['wording', 'consistency', 'source']) })).max(20) }),
};
export const outlineText = result => [result.title, ...result.sections.map((section, index) => `${index + 1}. ${section.heading}\n${section.points.map(point => `   · ${point}`).join('\n')}`)].join('\n\n');
export const articleSignature = article => JSON.stringify([article.title, article.summary, article.html, article.blocks]);
