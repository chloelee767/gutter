import type { CommentService } from '../core/contracts.js';
import { createCommentService } from '../core/comments.js';
import { gutterHome } from '../core/paths.js';
import { createReviewService, type GutterReviewService } from '../core/review.js';
import { createStore, type FileReviewStore } from '../core/store.js';

export interface CoreServices {
  home: string;
  store: FileReviewStore;
  comments: CommentService;
  reviews: GutterReviewService;
}

export function createCoreServices(
  opts: { home?: string; refreshPrOnFirstLoad?: boolean; notice?: (message: string) => void } = {},
): CoreServices {
  const home = opts.home ?? gutterHome();
  const store = createStore({ home });
  const comments = createCommentService(store);
  const reviews = createReviewService({ store, comments, refreshPrOnFirstLoad: opts.refreshPrOnFirstLoad, notice: opts.notice });
  return { home, store, comments, reviews };
}
