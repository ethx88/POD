// The main window hides its title bar, so the renderer reserves room for the traffic lights and paints a drag
// strip. A child window opens with the native title bar and must not do either. The renderer has no preload
// bridge, so the shell states the title bar mode of the window in the URL it loads.
const TITLEBAR_PARAM = 'titlebar';

// Only macOS hides the title bar of the main window; every other platform keeps the native frame.
function shellWindowUrl(origin, hash, platform) {
  const url = new URL(origin);
  if (platform === 'darwin') url.searchParams.set(TITLEBAR_PARAM, 'hidden');
  url.hash = hash || '';
  return url.href;
}

// A window opened from the shell resolves its URL against the one the shell loaded, search string included, so the
// mode of the main window travels to the child unless it is stripped here.
function childWindowUrl(url) {
  const parsed = new URL(url);
  parsed.searchParams.delete(TITLEBAR_PARAM);
  return parsed.href;
}

module.exports = { TITLEBAR_PARAM, childWindowUrl, shellWindowUrl };
