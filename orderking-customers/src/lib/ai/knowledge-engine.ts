/**
 * Searchable Knowledge Base Engine & Memory Store (§20, §21)
 */

export interface MemoryEntry {
  id: string;
  layer: "USER_PREFERENCES" | "PROJECT" | "CLIENT" | "FOUNDER_PREFERENCES" | "BUSINESS" | "TOOL" | "TASK_HISTORY" | "FINANCIAL_HISTORY" | "TECHNICAL_KNOWLEDGE";
  key: string;
  value: string;
  tags: string[];
  updatedAt: string;
}

export interface KnowledgeDocument {
  id: string;
  title: string;
  category: "SPEC" | "CONTRACT" | "MANUAL" | "CODE_AUDIT" | "FINANCIAL";
  content: string;
  tokens: string[];
  uploadedAt: string;
  author: string;
}

export interface SearchResult {
  documentId: string;
  title: string;
  category: string;
  matchScore: number;
  snippet: string;
}

export const INITIAL_KNOWLEDGE_DOCUMENTS: KnowledgeDocument[] = [];
export const INITIAL_MEMORY_ENTRIES: MemoryEntry[] = [];

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\w\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2);
}

export function searchKnowledgeBase(query: string, docs: KnowledgeDocument[]): SearchResult[] {
  const queryTokens = tokenize(query);
  if (queryTokens.length === 0) return [];

  const results: SearchResult[] = [];

  for (const doc of docs) {
    let matches = 0;
    for (const token of queryTokens) {
      if (doc.tokens.includes(token)) {
        matches++;
      }
    }

    if (matches > 0) {
      const score = Math.round((matches / queryTokens.length) * 100);
      const lowerContent = doc.content.toLowerCase();
      const firstIndex = lowerContent.indexOf(queryTokens[0]);
      const start = Math.max(0, firstIndex - 40);
      const snippet = doc.content.slice(start, start + 140) + "...";

      results.push({
        documentId: doc.id,
        title: doc.title,
        category: doc.category,
        matchScore: score,
        snippet,
      });
    }
  }

  return results.sort((a, b) => b.matchScore - a.matchScore);
}
