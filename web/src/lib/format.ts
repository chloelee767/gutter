import type { FileStatus, Target } from '../../../src/shared/types';

export function targetLabel(target: Target): string {
  switch (target.kind) {
    case 'local':
      return target.mergeBase ? `${target.base}...working tree` : `working tree vs ${target.base}`;
    case 'range':
      return `${target.base}${target.mergeBase ? '...' : '..'}${target.head}`;
    case 'pr':
      return `${target.owner}/${target.repo}#${target.number}`;
    case 'files':
      return 'files';
  }
}

export function statusLetter(status: FileStatus): string {
  switch (status) {
    case 'added':
      return 'A';
    case 'modified':
      return 'M';
    case 'deleted':
      return 'D';
    case 'renamed':
      return 'R';
    case 'copied':
      return 'C';
    case 'typechange':
      return 'T';
    case 'untracked':
      return 'U';
  }
}

export function statusWord(status: FileStatus): string {
  return status === 'untracked' ? 'untracked (new)' : status;
}
