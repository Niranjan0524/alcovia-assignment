import { visibleFaqs } from "../services/authorization.js";
import { searchFaqs as rankFaqs } from "../services/faqSearch.js";

export function searchFaqs(store, caller, args) {
  return { results: rankFaqs(visibleFaqs(store, caller.role), args.query) };
}
