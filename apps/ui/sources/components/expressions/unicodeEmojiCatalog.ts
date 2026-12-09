/**
 * The bundled Unicode emoji the picker and `:shortcode:` offer offline (0 network calls).
 *
 * A curated common set, not the full Unicode catalog: no emoji dataset is installed in this
 * workspace, so the full set and localized CLDR names wait on a dependency decision. Each entry
 * carries gemoji-style shortcodes (search and `:shortcode:`) and its English CLDR short name, which
 * is also the cell's accessibility name.
 */

export type UnicodeEmojiCategoryId =
  | 'people'
  | 'nature'
  | 'food'
  | 'activity'
  | 'travel'
  | 'objects'
  | 'symbols'
  | 'flags';

export type UnicodeEmoji = Readonly<{
  emoji: string;
  /** Gemoji-style shortcodes without colons; the first is the canonical one shown in the picker. */
  shortcodes: readonly string[];
  /** English CLDR short name. */
  name: string;
  category: UnicodeEmojiCategoryId;
}>;

type Row = readonly [emoji: string, shortcodes: string, name: string];

/** Category order is the picker's section order; the glyph marks the category in the jump strip. */
const CATEGORIES: ReadonlyArray<
  Readonly<{ id: UnicodeEmojiCategoryId; glyph: string; rows: readonly Row[] }>
> = [
  {
    id: 'people',
    glyph: '😀',
    rows: [
      ['😀', 'grinning', 'grinning face'],
      ['😃', 'smiley', 'grinning face with big eyes'],
      ['😄', 'smile', 'grinning face with smiling eyes'],
      ['😁', 'grin', 'beaming face with smiling eyes'],
      ['😆', 'laughing satisfied', 'grinning squinting face'],
      ['🥹', 'face_holding_back_tears', 'face holding back tears'],
      ['😅', 'sweat_smile', 'grinning face with sweat'],
      ['😂', 'joy', 'face with tears of joy'],
      ['🤣', 'rofl', 'rolling on the floor laughing'],
      ['🥲', 'smiling_face_with_tear', 'smiling face with tear'],
      ['😊', 'blush', 'smiling face with smiling eyes'],
      ['😇', 'innocent', 'smiling face with halo'],
      ['🙂', 'slightly_smiling_face', 'slightly smiling face'],
      ['🙃', 'upside_down_face', 'upside-down face'],
      ['😉', 'wink', 'winking face'],
      ['😌', 'relieved', 'relieved face'],
      ['😍', 'heart_eyes', 'smiling face with heart-eyes'],
      ['🥰', 'smiling_face_with_three_hearts', 'smiling face with hearts'],
      ['😘', 'kissing_heart', 'face blowing a kiss'],
      ['😋', 'yum', 'face savoring food'],
      ['😛', 'stuck_out_tongue', 'face with tongue'],
      ['😜', 'stuck_out_tongue_winking_eye', 'winking face with tongue'],
      ['🤪', 'zany_face', 'zany face'],
      ['🤨', 'raised_eyebrow', 'face with raised eyebrow'],
      ['🧐', 'monocle_face', 'face with monocle'],
      ['🤓', 'nerd_face', 'nerd face'],
      ['😎', 'sunglasses', 'smiling face with sunglasses'],
      ['🤩', 'star_struck', 'star-struck'],
      ['🥳', 'partying_face', 'partying face'],
      ['😏', 'smirk', 'smirking face'],
      ['😒', 'unamused', 'unamused face'],
      ['😞', 'disappointed', 'disappointed face'],
      ['😔', 'pensive', 'pensive face'],
      ['😟', 'worried', 'worried face'],
      ['😕', 'confused', 'confused face'],
      ['🙁', 'slightly_frowning_face', 'slightly frowning face'],
      ['😣', 'persevere', 'persevering face'],
      ['😖', 'confounded', 'confounded face'],
      ['😫', 'tired_face', 'tired face'],
      ['🥺', 'pleading_face', 'pleading face'],
      ['😢', 'cry', 'crying face'],
      ['😭', 'sob', 'loudly crying face'],
      ['😤', 'triumph', 'face with steam from nose'],
      ['😠', 'angry', 'angry face'],
      ['🤯', 'exploding_head', 'exploding head'],
      ['😳', 'flushed', 'flushed face'],
      ['😱', 'scream', 'face screaming in fear'],
      ['🤔', 'thinking', 'thinking face'],
      ['🫡', 'saluting_face', 'saluting face'],
      ['🤫', 'shushing_face', 'shushing face'],
      ['😶', 'no_mouth', 'face without mouth'],
      ['😐', 'neutral_face', 'neutral face'],
      ['🙄', 'roll_eyes', 'face with rolling eyes'],
      ['😬', 'grimacing', 'grimacing face'],
      ['😴', 'sleeping', 'sleeping face'],
      ['🤤', 'drooling_face', 'drooling face'],
      ['😵', 'dizzy_face', 'face with crossed-out eyes'],
      ['🥴', 'woozy_face', 'woozy face'],
      ['🤠', 'cowboy_hat_face', 'cowboy hat face'],
      ['🤖', 'robot', 'robot'],
      ['👻', 'ghost', 'ghost'],
      ['💀', 'skull', 'skull'],
      ['👋', 'wave', 'waving hand'],
      ['🤚', 'raised_back_of_hand', 'raised back of hand'],
      ['✋', 'hand raised_hand', 'raised hand'],
      ['👌', 'ok_hand', 'OK hand'],
      ['🤌', 'pinched_fingers', 'pinched fingers'],
      ['✌️', 'v', 'victory hand'],
      ['🤞', 'crossed_fingers', 'crossed fingers'],
      ['🤟', 'love_you_gesture', 'love-you gesture'],
      ['🤘', 'metal', 'sign of the horns'],
      ['👈', 'point_left', 'backhand index pointing left'],
      ['👉', 'point_right', 'backhand index pointing right'],
      ['👆', 'point_up_2', 'backhand index pointing up'],
      ['👇', 'point_down', 'backhand index pointing down'],
      ['👍', '+1 thumbsup', 'thumbs up'],
      ['👎', '-1 thumbsdown', 'thumbs down'],
      ['✊', 'fist_raised fist', 'raised fist'],
      ['👊', 'fist_oncoming punch', 'oncoming fist'],
      ['👏', 'clap', 'clapping hands'],
      ['🙌', 'raised_hands', 'raising hands'],
      ['🫶', 'heart_hands', 'heart hands'],
      ['👐', 'open_hands', 'open hands'],
      ['🤝', 'handshake', 'handshake'],
      ['🙏', 'pray', 'folded hands'],
      ['✍️', 'writing_hand', 'writing hand'],
      ['💪', 'muscle', 'flexed biceps'],
      ['🧠', 'brain', 'brain'],
      ['👀', 'eyes', 'eyes'],
      ['👁️', 'eye', 'eye'],
    ],
  },
  {
    id: 'nature',
    glyph: '🐶',
    rows: [
      ['🐶', 'dog', 'dog face'],
      ['🐱', 'cat', 'cat face'],
      ['🦊', 'fox_face', 'fox'],
      ['🐻', 'bear', 'bear'],
      ['🐼', 'panda_face', 'panda'],
      ['🐨', 'koala', 'koala'],
      ['🐯', 'tiger', 'tiger face'],
      ['🦁', 'lion', 'lion'],
      ['🐸', 'frog', 'frog'],
      ['🐵', 'monkey_face', 'monkey face'],
      ['🙈', 'see_no_evil', 'see-no-evil monkey'],
      ['🐔', 'chicken', 'chicken'],
      ['🐧', 'penguin', 'penguin'],
      ['🦉', 'owl', 'owl'],
      ['🦄', 'unicorn', 'unicorn'],
      ['🐝', 'bee honeybee', 'honeybee'],
      ['🐛', 'bug', 'bug'],
      ['🦋', 'butterfly', 'butterfly'],
      ['🐢', 'turtle', 'turtle'],
      ['🐙', 'octopus', 'octopus'],
      ['🐳', 'whale', 'spouting whale'],
      ['🦖', 't-rex', 'T-Rex'],
      ['🌵', 'cactus', 'cactus'],
      ['🌲', 'evergreen_tree', 'evergreen tree'],
      ['🌱', 'seedling', 'seedling'],
      ['🍀', 'four_leaf_clover', 'four leaf clover'],
      ['🌸', 'cherry_blossom', 'cherry blossom'],
      ['🌻', 'sunflower', 'sunflower'],
      ['🌈', 'rainbow', 'rainbow'],
      ['☀️', 'sunny', 'sun'],
      ['🌙', 'crescent_moon', 'crescent moon'],
      ['⭐', 'star', 'star'],
      ['🌟', 'star2', 'glowing star'],
      ['⚡', 'zap', 'high voltage'],
      ['🔥', 'fire', 'fire'],
      ['❄️', 'snowflake', 'snowflake'],
      ['🌊', 'ocean', 'water wave'],
      ['☔', 'umbrella', 'umbrella with rain drops'],
    ],
  },
  {
    id: 'food',
    glyph: '🍕',
    rows: [
      ['🍎', 'apple', 'red apple'],
      ['🍋', 'lemon', 'lemon'],
      ['🍌', 'banana', 'banana'],
      ['🍉', 'watermelon', 'watermelon'],
      ['🍓', 'strawberry', 'strawberry'],
      ['🥑', 'avocado', 'avocado'],
      ['🌶️', 'hot_pepper', 'hot pepper'],
      ['🥐', 'croissant', 'croissant'],
      ['🍞', 'bread', 'bread'],
      ['🧀', 'cheese', 'cheese wedge'],
      ['🍔', 'hamburger', 'hamburger'],
      ['🍟', 'fries', 'french fries'],
      ['🍕', 'pizza', 'pizza'],
      ['🌮', 'taco', 'taco'],
      ['🍣', 'sushi', 'sushi'],
      ['🍜', 'ramen', 'steaming bowl'],
      ['🍩', 'doughnut', 'doughnut'],
      ['🍪', 'cookie', 'cookie'],
      ['🎂', 'birthday', 'birthday cake'],
      ['🍰', 'cake', 'shortcake'],
      ['🍫', 'chocolate_bar', 'chocolate bar'],
      ['🍿', 'popcorn', 'popcorn'],
      ['☕', 'coffee', 'hot beverage'],
      ['🍵', 'tea', 'teacup without handle'],
      ['🧋', 'bubble_tea', 'bubble tea'],
      ['🍺', 'beer', 'beer mug'],
      ['🍻', 'beers', 'clinking beer mugs'],
      ['🥂', 'clinking_glasses', 'clinking glasses'],
      ['🍷', 'wine_glass', 'wine glass'],
      ['🍾', 'champagne', 'bottle with popping cork'],
    ],
  },
  {
    id: 'activity',
    glyph: '⚽',
    rows: [
      ['⚽', 'soccer', 'soccer ball'],
      ['🏀', 'basketball', 'basketball'],
      ['🏈', 'football', 'american football'],
      ['🎾', 'tennis', 'tennis'],
      ['🏓', 'ping_pong', 'ping pong'],
      ['🎯', 'dart', 'bullseye'],
      ['🎳', 'bowling', 'bowling'],
      ['🏆', 'trophy', 'trophy'],
      ['🥇', '1st_place_medal', '1st place medal'],
      ['🏅', 'medal_sports', 'sports medal'],
      ['🎮', 'video_game', 'video game'],
      ['🎲', 'game_die', 'game die'],
      ['🧩', 'jigsaw', 'puzzle piece'],
      ['♟️', 'chess_pawn', 'chess pawn'],
      ['🎨', 'art', 'artist palette'],
      ['🎬', 'clapper', 'clapper board'],
      ['🎤', 'microphone', 'microphone'],
      ['🎧', 'headphones', 'headphone'],
      ['🎸', 'guitar', 'guitar'],
      ['🎹', 'musical_keyboard', 'musical keyboard'],
      ['🎉', 'tada', 'party popper'],
      ['🎊', 'confetti_ball', 'confetti ball'],
      ['🎈', 'balloon', 'balloon'],
      ['🎁', 'gift', 'wrapped gift'],
    ],
  },
  {
    id: 'travel',
    glyph: '🚗',
    rows: [
      ['🚀', 'rocket', 'rocket'],
      ['🛸', 'flying_saucer', 'flying saucer'],
      ['✈️', 'airplane', 'airplane'],
      ['🚁', 'helicopter', 'helicopter'],
      ['🚗', 'car red_car', 'automobile'],
      ['🚕', 'taxi', 'taxi'],
      ['🚌', 'bus', 'bus'],
      ['🚲', 'bike', 'bicycle'],
      ['🚂', 'steam_locomotive', 'locomotive'],
      ['🚢', 'ship', 'ship'],
      ['🛳️', 'passenger_ship', 'passenger ship'],
      ['⛵', 'boat sailboat', 'sailboat'],
      ['🚧', 'construction', 'construction'],
      ['🚦', 'vertical_traffic_light', 'vertical traffic light'],
      ['🗺️', 'world_map', 'world map'],
      ['🧭', 'compass', 'compass'],
      ['🏔️', 'mountain_snow', 'snow-capped mountain'],
      ['🏖️', 'beach_umbrella', 'beach with umbrella'],
      ['🏝️', 'desert_island', 'desert island'],
      ['🏠', 'house', 'house'],
      ['🏢', 'office', 'office building'],
      ['🏰', 'european_castle', 'castle'],
      ['🌍', 'earth_africa', 'globe showing Europe-Africa'],
      ['🌌', 'milky_way', 'milky way'],
    ],
  },
  {
    id: 'objects',
    glyph: '💡',
    rows: [
      ['💡', 'bulb', 'light bulb'],
      ['🔦', 'flashlight', 'flashlight'],
      ['💻', 'computer', 'laptop'],
      ['🖥️', 'desktop_computer', 'desktop computer'],
      ['⌨️', 'keyboard', 'keyboard'],
      ['🖱️', 'computer_mouse', 'computer mouse'],
      ['📱', 'iphone', 'mobile phone'],
      ['🔋', 'battery', 'battery'],
      ['🔌', 'electric_plug', 'electric plug'],
      ['💾', 'floppy_disk', 'floppy disk'],
      ['📦', 'package', 'package'],
      ['📌', 'pushpin', 'pushpin'],
      ['📎', 'paperclip', 'paperclip'],
      ['✏️', 'pencil2', 'pencil'],
      ['📝', 'memo pencil', 'memo'],
      ['📚', 'books', 'books'],
      ['📈', 'chart_with_upwards_trend', 'chart increasing'],
      ['📉', 'chart_with_downwards_trend', 'chart decreasing'],
      ['📊', 'bar_chart', 'bar chart'],
      ['🗂️', 'card_index_dividers', 'card index dividers'],
      ['🔒', 'lock', 'locked'],
      ['🔑', 'key', 'key'],
      ['🔨', 'hammer', 'hammer'],
      ['🛠️', 'hammer_and_wrench', 'hammer and wrench'],
      ['🔧', 'wrench', 'wrench'],
      ['⚙️', 'gear', 'gear'],
      ['🧪', 'test_tube', 'test tube'],
      ['🔬', 'microscope', 'microscope'],
      ['🔭', 'telescope', 'telescope'],
      ['📣', 'mega', 'megaphone'],
      ['🔔', 'bell', 'bell'],
      ['⏰', 'alarm_clock', 'alarm clock'],
      ['⏳', 'hourglass_flowing_sand', 'hourglass not done'],
      ['🧯', 'fire_extinguisher', 'fire extinguisher'],
      ['🪄', 'magic_wand', 'magic wand'],
      ['💎', 'gem', 'gem stone'],
    ],
  },
  {
    id: 'symbols',
    glyph: '❤️',
    rows: [
      ['❤️', 'heart', 'red heart'],
      ['🧡', 'orange_heart', 'orange heart'],
      ['💛', 'yellow_heart', 'yellow heart'],
      ['💚', 'green_heart', 'green heart'],
      ['💙', 'blue_heart', 'blue heart'],
      ['💜', 'purple_heart', 'purple heart'],
      ['🖤', 'black_heart', 'black heart'],
      ['💔', 'broken_heart', 'broken heart'],
      ['💯', '100', 'hundred points'],
      ['✅', 'white_check_mark', 'check mark button'],
      ['☑️', 'ballot_box_with_check', 'check box with check'],
      ['✔️', 'heavy_check_mark', 'check mark'],
      ['❌', 'x', 'cross mark'],
      ['❓', 'question', 'red question mark'],
      ['❗', 'exclamation heavy_exclamation_mark', 'red exclamation mark'],
      ['⚠️', 'warning', 'warning'],
      ['🚫', 'no_entry_sign', 'prohibited'],
      ['⛔', 'no_entry', 'no entry'],
      ['🆗', 'ok', 'OK button'],
      ['🆕', 'new', 'NEW button'],
      ['🔴', 'red_circle', 'red circle'],
      ['🟡', 'yellow_circle', 'yellow circle'],
      ['🟢', 'green_circle', 'green circle'],
      ['🔵', 'large_blue_circle', 'blue circle'],
      ['➕', 'heavy_plus_sign', 'plus'],
      ['➖', 'heavy_minus_sign', 'minus'],
      ['🔁', 'repeat', 'repeat button'],
      ['🔄', 'arrows_counterclockwise', 'counterclockwise arrows button'],
      ['✨', 'sparkles', 'sparkles'],
      ['💥', 'boom collision', 'collision'],
      ['💬', 'speech_balloon', 'speech balloon'],
      ['💤', 'zzz', 'ZZZ'],
    ],
  },
  {
    id: 'flags',
    glyph: '🏁',
    rows: [
      ['🏁', 'checkered_flag', 'chequered flag'],
      ['🚩', 'triangular_flag_on_post', 'triangular flag'],
      ['🏳️', 'white_flag', 'white flag'],
      ['🏴', 'black_flag', 'black flag'],
      ['🏳️‍🌈', 'rainbow_flag', 'rainbow flag'],
      ['🇺🇸', 'us', 'flag: United States'],
      ['🇬🇧', 'gb uk', 'flag: United Kingdom'],
      ['🇪🇺', 'eu european_union', 'flag: European Union'],
      ['🇫🇷', 'fr', 'flag: France'],
      ['🇩🇪', 'de', 'flag: Germany'],
      ['🇪🇸', 'es', 'flag: Spain'],
      ['🇮🇹', 'it', 'flag: Italy'],
      ['🇯🇵', 'jp', 'flag: Japan'],
      ['🇨🇳', 'cn', 'flag: China'],
      ['🇧🇷', 'brazil', 'flag: Brazil'],
      ['🇮🇳', 'india', 'flag: India'],
      ['🇨🇦', 'canada', 'flag: Canada'],
      ['🇺🇦', 'ukraine', 'flag: Ukraine'],
      ['🇳🇱', 'netherlands', 'flag: Netherlands'],
      ['🇨🇭', 'switzerland', 'flag: Switzerland'],
    ],
  },
];

export const UNICODE_EMOJI_CATEGORIES: ReadonlyArray<
  Readonly<{
    id: UnicodeEmojiCategoryId;
    glyph: string;
    emoji: readonly UnicodeEmoji[];
  }>
> = CATEGORIES.map(({ id, glyph, rows }) => ({
  id,
  glyph,
  emoji: rows.map(([emoji, shortcodes, name]) => ({
    emoji,
    shortcodes: shortcodes.split(' '),
    name,
    category: id,
  })),
}));

const BY_EMOJI: ReadonlyMap<string, UnicodeEmoji> = new Map(
  UNICODE_EMOJI_CATEGORIES.flatMap((category) =>
    category.emoji.map((entry) => [entry.emoji, entry] as const),
  ),
);

export function findUnicodeEmoji(emoji: string): UnicodeEmoji | null {
  return BY_EMOJI.get(emoji) ?? null;
}

function normalizeQuery(query: string): string {
  return query
    .trim()
    .toLowerCase()
    .replace(/^:+|:+$/g, '');
}

/**
 * Shortcode prefix matches first, then shortcode or name substrings, in catalog order within each rank.
 * An empty query matches nothing: browsing is the category list's job.
 */
export function searchUnicodeEmoji(
  query: string,
  limit: number,
): readonly UnicodeEmoji[] {
  const needle = normalizeQuery(query);
  if (!needle || limit <= 0) return [];
  const prefix: UnicodeEmoji[] = [];
  const contains: UnicodeEmoji[] = [];
  for (const category of UNICODE_EMOJI_CATEGORIES) {
    for (const entry of category.emoji) {
      if (entry.shortcodes.some((code) => code.startsWith(needle)))
        prefix.push(entry);
      else if (
        entry.shortcodes.some((code) => code.includes(needle)) ||
        entry.name.toLowerCase().includes(needle)
      )
        contains.push(entry);
    }
  }
  return [...prefix, ...contains].slice(0, limit);
}
