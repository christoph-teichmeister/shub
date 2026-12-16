import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isReviewUrl } from '../shared/links.ts';

test('isReviewUrl matches GitLab MRs and GitHub PRs only', () => {
  assert.ok(isReviewUrl('https://gitlab.beyonder.de/infraview/infra-view-perso-tool/-/merge_requests/93'));
  assert.ok(isReviewUrl('https://github.com/christoph-teichmeister/shub/pull/404'));
  assert.ok(!isReviewUrl('https://gitlab.beyonder.de/infraview/infra-view-perso-tool/-/issues/11'));
  assert.ok(!isReviewUrl('https://example.com/pull/1'));
  assert.ok(!isReviewUrl('https://evil.example/?u=https://github.com/a/b/pull/1'));
  assert.ok(!isReviewUrl('https://evil.example/?u=https://gitlab.com/a/-/merge_requests/1'));
});
