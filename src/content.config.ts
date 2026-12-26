import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const notes = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/notes' }),
  schema: z.object({
    title: z.string().optional(),
    date: z.coerce.date(),
    tags: z.array(z.string()).default(['随想']),
    pinned: z.boolean().default(false),
    paper: z.enum(['newsprint', 'aged', 'cream', 'manila', 'kraft']).optional(),
    pinStyle: z.enum(['red-tack', 'brass-tack', 'tape', 'clip', 'teal-tack']).optional(),
    stamp: z.string().optional(),
    image: z.string().optional(),
    imageCaption: z.string().optional(),
  }),
});

export const collections = { notes };
