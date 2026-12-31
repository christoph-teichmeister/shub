// Emoji shortcodes: `:slight_smile:` or `:slight-smile:`. ponytail: a hand-picked list, no emoji package; add lines here.
const LIST = `
smile 😄 smiley 😃 grinning 😀 grin 😁 laughing 😆 sweat_smile 😅 joy 😂 rofl 🤣 slight_smile 🙂 upside_down 🙃
wink 😉 blush 😊 innocent 😇 heart_eyes 😍 star_struck 🤩 kissing_heart 😘 yum 😋 stuck_out_tongue 😛
stuck_out_tongue_winking_eye 😜 zany 🤪 money_mouth 🤑 hugs 🤗 hand_over_mouth 🤭 shush 🤫 thinking 🤔 zipper_mouth 🤐
raised_eyebrow 🤨 neutral_face 😐 expressionless 😑 no_mouth 😶 smirk 😏 unamused 😒 roll_eyes 🙄 grimacing 😬 relieved 😌
pensive 😔 sleepy 😪 sleeping 😴 drooling 🤤 mask 😷 nauseated 🤢 vomiting 🤮 sneezing 🤧 hot 🥵 cold 🥶 woozy 🥴
dizzy_face 😵 exploding_head 🤯 cowboy 🤠 partying 🥳 sunglasses 😎 nerd 🤓 monocle 🧐 confused 😕 worried 😟
slight_frown 🙁 open_mouth 😮 astonished 😲 flushed 😳 pleading 🥺 fearful 😨 cold_sweat 😰 cry 😢 sob 😭 scream 😱
disappointed 😞 sweat 😓 weary 😩 tired_face 😫 yawning 🥱 triumph 😤 rage 😡 angry 😠 swearing 🤬 smiling_imp 😈 skull 💀
poop 💩 clown 🤡 ghost 👻 alien 👽 robot 🤖 see_no_evil 🙈 hear_no_evil 🙉 speak_no_evil 🙊 melting 🫠 saluting 🫡
wave 👋 raised_hand ✋ ok_hand 👌 pinched_fingers 🤌 v ✌️ crossed_fingers 🤞 metal 🤘 call_me 🤙 point_left 👈
point_right 👉 point_up 👆 point_down 👇 +1 👍 thumbsup 👍 -1 👎 thumbsdown 👎 fist ✊ punch 👊 clap 👏 raised_hands 🙌
open_hands 👐 handshake 🤝 pray 🙏 muscle 💪 shrug 🤷 facepalm 🤦 eyes 👀 brain 🧠
heart ❤️ orange_heart 🧡 yellow_heart 💛 green_heart 💚 blue_heart 💙 purple_heart 💜 black_heart 🖤 broken_heart 💔
sparkling_heart 💖 100 💯 boom 💥 collision 💥 dizzy 💫 sweat_drops 💦 dash 💨 zzz 💤 speech_balloon 💬 thought_balloon 💭
fire 🔥 sparkles ✨ star ⭐ star2 🌟 zap ⚡ sun ☀️ moon 🌙 cloud ☁️ rain 🌧️ snowflake ❄️ rainbow 🌈 ocean 🌊
dog 🐶 cat 🐱 mouse 🐭 fox 🦊 bear 🐻 panda 🐼 monkey 🐵 pig 🐷 frog 🐸 chicken 🐔 penguin 🐧 unicorn 🦄 bee 🐝 bug 🐛
snail 🐌 turtle 🐢 snake 🐍 octopus 🐙 crab 🦀 whale 🐳 seedling 🌱 evergreen_tree 🌲 four_leaf_clover 🍀 rose 🌹
apple 🍎 banana 🍌 avocado 🥑 pizza 🍕 hamburger 🍔 fries 🍟 taco 🌮 popcorn 🍿 cookie 🍪 cake 🍰 birthday 🎂 doughnut 🍩
coffee ☕ tea 🍵 beer 🍺 beers 🍻 wine_glass 🍷 cocktail 🍸 champagne 🍾
tada 🎉 confetti_ball 🎊 balloon 🎈 gift 🎁 trophy 🏆 medal 🏅 soccer ⚽ video_game 🎮 dart 🎯 game_die 🎲 art 🎨 music 🎵
rocket 🚀 airplane ✈️ car 🚗 bike 🚲 house 🏠 office 🏢
watch ⌚ iphone 📱 computer 💻 keyboard ⌨️ floppy_disk 💾 camera 📷 tv 📺 bulb 💡 flashlight 🔦 book 📖 books 📚 memo 📝
pencil ✏️ paperclip 📎 pushpin 📌 scissors ✂️ lock 🔒 unlock 🔓 key 🔑 hammer 🔨 wrench 🔧 gear ⚙️ link 🔗 magnet 🧲
test_tube 🧪 pill 💊 package 📦 email 📧 inbox 📥 calendar 📅 chart 📈 chart_down 📉 clipboard 📋 folder 📁 wastebasket 🗑️
moneybag 💰 money 💸 hourglass ⏳ alarm_clock ⏰ bell 🔔 mega 📣 mag 🔍 shield 🛡️ construction 🚧 rotating_light 🚨
warning ⚠️ no_entry ⛔ x ❌ check ✅ white_check_mark ✅ heavy_check_mark ✔️ question ❓ exclamation ❗ red_circle 🔴
green_circle 🟢 yellow_circle 🟡 blue_circle 🔵 recycle ♻️ arrow_right ➡️ arrow_left ⬅️ arrow_up ⬆️ arrow_down ⬇️
`;

const words = LIST.trim().split(/\s+/);
export const EMOJI = new Map<string, string>();
for (let i = 0; i < words.length; i += 2) EMOJI.set(words[i], words[i + 1]);

const key = (name: string) => name.toLowerCase().replace(/(?<=.)-/g, '_'); // "-1" keeps its minus

// Code spans, fences (also unclosed) and URLs match first and stay as written. Shortcodes in a row are one match,
// so "std::v::x" is none.
const CODE_OR_SHORTCODES = /(```[\s\S]*?(?:```|$)|`[^`\n]*`|https?:\/\/[^\s`]+)|(?<![\w:])(?::[\w+-]+:)+/g;

/** Known shortcodes become their emoji, except inside code and URLs. */
export const emojify = (text: string): string =>
  text.replace(CODE_OR_SHORTCODES, (all, skip) =>
    skip ? all : all.replace(/:([\w+-]+):/g, (one, name) => EMOJI.get(key(name)) ?? one),
  );

/** Whether the end of `before` is in a code block or span. */
const inCode = (before: string) => {
  const parts = before.split('```');
  return parts.length % 2 === 0 || parts.at(-1)!.split('\n').at(-1)!.split('`').length % 2 === 0;
};

export interface Token {
  /** Where the ":" is. */
  from: number;
  /** A closed `:name:` of a known emoji: replace it at once. */
  emoji?: string;
  /** An open `:xy`: what to offer. */
  matches: [name: string, emoji: string][];
}

/** The shortcode being typed at the end of `before` (the text left of the caret), or null. */
export function shortcodeAt(before: string): Token | null {
  const m = /(?<![\w:/]):([a-z+][\w+-]+|[+-]1)(:?)$/i.exec(before);
  if (!m || inCode(before.slice(0, m.index))) return null;
  const name = key(m[1]);
  if (m[2]) {
    const emoji = EMOJI.get(name);
    return emoji ? { from: m.index, emoji, matches: [] } : null;
  }
  const all = [...EMOJI].filter(([n]) => n.includes(name));
  // Names that start with it first.
  all.sort(([a], [b]) => Number(b.startsWith(name)) - Number(a.startsWith(name)));
  return all.length ? { from: m.index, matches: all.slice(0, 6) } : null;
}
