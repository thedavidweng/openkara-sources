import { artwork, defineSource, fail, mediaUrls, numberFrom, refuse, request, session, wordLyrics } from "openkara-source-kit";
import manifest from "../manifest.json" with { type: "json" };

const API = "https://api.example.org";

export default defineSource(manifest, {
  signIn: {
    async start() {
      return { presentation: { kind: "qr", content: "scan me", text: "Scan it." }, expires_in_ms: 60_000, state: "ticket" };
    },
    poll: (ticket) => request(`${API}/poll?${ticket}`),
    async verify(credentials) {
      const { name } = await request(`${API}/me`, { headers: { cookie: `key=${credentials.key}` } });
      if (!name) fail("session_expired");
      return { account: { id: "1", display_name: name }, credentials: { key: credentials.key } };
    },
  },
  async search({ query, cursor }) {
    return { items: [{ query, page: numberFrom(cursor, 1) }], next_cursor: null };
  },
  async playlists() {
    if ((await request(`${API}/playlists?${session.credentials.key}`)).expired) fail("session_expired");
    return { items: [], next_cursor: null };
  },
  async "tracks.get"({ track_ids }) {
    return { items: [artwork("http://img.example.org/a.jpg"), artwork("https://elsewhere.example.org/a.jpg"), artwork("")], missing_ids: track_ids };
  },
  async "media.resolve"() {
    const [url] = mediaUrls([null, "https://elsewhere.example.org/a", "//media.example.org/a"]);
    return refuse("unavailable", url);
  },
  async "lyrics.get"() {
    const word = (start, end, text) => ({ start, end, text });
    return { lyrics: wordLyrics([{ start: 1000, end: 3000, words: [word(1000, 1500, "A&B"), word(1500, 1600, " "), word(1600, 3000, "c ")] }, { start: 4000, end: 5000, words: [] }]) };
  },
});
