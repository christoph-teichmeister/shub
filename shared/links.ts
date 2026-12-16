// MR / PR links: one definition for the server (session names) and the web app (open in the Chrome pane).
export const GITHUB_PR = /https?:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)/;
export const GITLAB_MR = /https?:\/\/([^/\s]+)\/(\S+?)\/-\/merge_requests\/(\d+)/;

/** True for a GitLab merge request or GitHub pull request link: the URL itself, not a link inside its query string. */
export const isReviewUrl = (url: string): boolean => {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  return u.hostname === 'github.com'
    ? /^\/[^/]+\/[^/]+\/pull\/\d+/.test(u.pathname)
    : /\/-\/merge_requests\/\d+/.test(u.pathname);
};
