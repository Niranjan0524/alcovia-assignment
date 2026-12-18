const STOP_WORDS = new Set([
  "a", "an", "the", "is", "are", "do", "does", "i", "my", "to", "of", "for", "and", "or",
  "what", "how", "when", "where", "can", "with", "be", "on", "in", "it", "your", "you",
]);

export function normalizeFaqText(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function keywords(text) {
  return [...new Set(normalizeFaqText(text).split(" ").filter((word) => word.length > 1 && !STOP_WORDS.has(word)))];
}

function scoreFaq(faq, query) {
  const phrase = normalizeFaqText(query);
  const question = normalizeFaqText(faq.source.question);
  const answer = normalizeFaqText(faq.source.answer);
  const haystack = `${question} ${answer}`;
  const phraseMatch = phrase.length > 0 && (question.includes(phrase) || answer.includes(phrase));
  const words = keywords(query);
  const overlap = words.filter((word) => haystack.includes(word)).length;
  const enoughOverlap = words.length === 0 ? false : words.length === 1 ? overlap === 1 : overlap >= 2 && overlap / words.length >= 0.5;
  if (!phraseMatch && !enoughOverlap) return null;
  return {
    faq,
    phraseMatch,
    overlap,
    updatedAt: faq.updatedAt,
    questionKey: question,
  };
}

function projectFaq(match, superseded) {
  const result = {
    faq_id: match.faq.source.faq_id,
    question: match.faq.source.question,
    answer: match.faq.source.answer,
    updated_at: match.faq.source.updated_at,
  };
  if (superseded) result.superseded = true;
  return result;
}

export function searchFaqs(faqs, query) {
  const matches = faqs.map((faq) => scoreFaq(faq, query)).filter(Boolean);
  const groups = new Map();
  for (const match of matches) {
    const group = groups.get(match.questionKey) ?? [];
    group.push(match);
    groups.set(match.questionKey, group);
  }

  const ranked = [...groups.values()]
    .map((group) => {
      const ordered = [...group].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      const primary = ordered[0];
      const best = group.reduce((winner, item) => {
        if (item.phraseMatch !== winner.phraseMatch) return item.phraseMatch ? item : winner;
        if (item.overlap !== winner.overlap) return item.overlap > winner.overlap ? item : winner;
        return item.updatedAt > winner.updatedAt ? item : winner;
      }, group[0]);
      return { ordered, primary, best };
    })
    .sort((a, b) => {
      if (a.best.phraseMatch !== b.best.phraseMatch) return a.best.phraseMatch ? -1 : 1;
      if (a.best.overlap !== b.best.overlap) return b.best.overlap - a.best.overlap;
      return b.primary.updatedAt.localeCompare(a.primary.updatedAt);
    });

  return ranked.flatMap(({ ordered }) => ordered.map((match, index) => projectFaq(match, index > 0)));
}
