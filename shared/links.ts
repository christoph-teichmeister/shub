// MR / PR links: one definition for the server (session names) and the web app (open in the Chrome pane).
export const GITHUB_PR = /https?:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)/;
export const GITLAB_MR = /https?:\/\/([^/\s]+)\/(\S+?)\/-\/merge_requests\/(\d+)/;

/** True for a GitLab merge request or GitHub pull request link. */
export const isReviewUrl = (url: string): boolean => GITHUB_PR.test(url) || GITLAB_MR.test(url);
