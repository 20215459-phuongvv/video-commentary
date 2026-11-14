import { z } from 'zod';

export const LANGS = ['vi', 'es', 'pt'] as const;
export type Lang = (typeof LANGS)[number];

const perLang = z.object({ vi: z.string(), es: z.string(), pt: z.string() });

export const commentOptionSchema = z.object({ reasoning: z.string(), anchors: perLang, text: perLang });
export const commentItemSchema = z.object({ idx: z.number().int(), options: z.array(commentOptionSchema) });
/** Parsed form of Gemini's comment response. */
export const commentResponseSchema = z.object({ items: z.array(commentItemSchema) });

export type CommentOption = z.infer<typeof commentOptionSchema>;
export type CommentItem = z.infer<typeof commentItemSchema>;
export type CommentResponse = z.infer<typeof commentResponseSchema>;

const PER_LANG_JSON = {
  type: 'object',
  properties: { vi: { type: 'string' }, es: { type: 'string' }, pt: { type: 'string' } },
  required: ['vi', 'es', 'pt'],
};

/** JSON schema passed to Gemini as `responseSchema`; mirrors `commentResponseSchema`. */
export const COMMENT_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          idx: { type: 'integer' },
          options: {
            type: 'array',
            items: {
              type: 'object',
              properties: { reasoning: { type: 'string' }, anchors: PER_LANG_JSON, text: PER_LANG_JSON },
              required: ['reasoning', 'anchors', 'text'],
            },
          },
        },
        required: ['idx', 'options'],
      },
    },
  },
  required: ['items'],
};
