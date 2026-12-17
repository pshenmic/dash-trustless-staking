/** A curated chat set, grouped for the picker. Each entry is [character, accessible name]. */
export interface EmojiGroup {
  label: string
  emojis: Array<[string, string]>
}

export const EMOJI_GROUPS: EmojiGroup[] = [
  {
    label: 'Smileys',
    emojis: [
      ['😀', 'grinning'],
      ['😃', 'smiling'],
      ['😄', 'grin'],
      ['😁', 'beaming'],
      ['😆', 'laughing'],
      ['😂', 'tears of joy'],
      ['🤣', 'rolling on the floor laughing'],
      ['😊', 'blush'],
      ['🙂', 'slight smile'],
      ['😉', 'wink'],
      ['😍', 'heart eyes'],
      ['😘', 'kiss'],
      ['😎', 'sunglasses'],
      ['🤩', 'star-struck'],
      ['🥳', 'partying'],
      ['🥺', 'pleading'],
      ['🤔', 'thinking'],
      ['🤨', 'raised eyebrow'],
      ['😐', 'neutral'],
      ['🙄', 'eye roll'],
      ['😴', 'sleeping'],
      ['😅', 'sweat smile'],
      ['😬', 'grimace'],
      ['🫠', 'melting'],
      ['😭', 'sobbing'],
      ['😢', 'sad'],
      ['😱', 'screaming'],
      ['😤', 'huffing'],
      ['😡', 'angry'],
      ['🤯', 'mind blown'],
      ['🤗', 'hugging'],
      ['😇', 'halo']
    ]
  },
  {
    label: 'Gestures',
    emojis: [
      ['👍', 'thumbs up'],
      ['👎', 'thumbs down'],
      ['👏', 'clapping'],
      ['🙌', 'raised hands'],
      ['🤝', 'handshake'],
      ['✌️', 'victory'],
      ['🤞', 'crossed fingers'],
      ['👌', 'ok hand'],
      ['🫡', 'salute'],
      ['🙏', 'folded hands'],
      ['💪', 'flexed biceps'],
      ['👋', 'waving hand'],
      ['🤙', 'call me'],
      ['🖖', 'vulcan salute'],
      ['👊', 'fist bump'],
      ['✊', 'raised fist'],
      ['🫶', 'heart hands']
    ]
  },
  {
    label: 'Hearts',
    emojis: [
      ['❤️', 'red heart'],
      ['🧡', 'orange heart'],
      ['💛', 'yellow heart'],
      ['💚', 'green heart'],
      ['💙', 'blue heart'],
      ['💜', 'purple heart'],
      ['🖤', 'black heart'],
      ['🤍', 'white heart'],
      ['💔', 'broken heart'],
      ['💯', 'hundred points'],
      ['✨', 'sparkles'],
      ['⭐', 'star'],
      ['🌟', 'glowing star']
    ]
  },
  {
    label: 'Animals',
    emojis: [
      ['🐶', 'dog'],
      ['🐱', 'cat'],
      ['🐭', 'mouse'],
      ['🐹', 'hamster'],
      ['🐻', 'bear'],
      ['🦊', 'fox'],
      ['🐼', 'panda'],
      ['🐨', 'koala'],
      ['🐯', 'tiger'],
      ['🦁', 'lion'],
      ['🐮', 'cow'],
      ['🐷', 'pig'],
      ['🐸', 'frog'],
      ['🐵', 'monkey'],
      ['🦄', 'unicorn'],
      ['🐝', 'bee'],
      ['🐢', 'turtle'],
      ['🐳', 'whale'],
      ['🦅', 'eagle'],
      ['🐺', 'wolf'],
      ['🦉', 'owl'],
      ['🐙', 'octopus']
    ]
  },
  {
    label: 'Food & drink',
    emojis: [
      ['🍕', 'pizza'],
      ['🍔', 'burger'],
      ['🍟', 'fries'],
      ['🍣', 'sushi'],
      ['🍜', 'noodles'],
      ['🍩', 'donut'],
      ['🍪', 'cookie'],
      ['🍰', 'cake'],
      ['🍎', 'apple'],
      ['🥑', 'avocado'],
      ['🍿', 'popcorn'],
      ['☕', 'coffee'],
      ['🍺', 'beer'],
      ['🍻', 'beers'],
      ['🍷', 'wine'],
      ['🥂', 'clinking glasses'],
      ['🥃', 'whisky'],
      ['🧂', 'salt']
    ]
  },
  {
    label: 'Staking & tech',
    emojis: [
      ['💰', 'money bag'],
      ['💸', 'money with wings'],
      ['🪙', 'coin'],
      ['💎', 'gem'],
      ['🏦', 'bank'],
      ['📈', 'chart up'],
      ['📉', 'chart down'],
      ['📊', 'bar chart'],
      ['🧾', 'receipt'],
      ['🔒', 'lock'],
      ['🔑', 'key'],
      ['🛠️', 'tools'],
      ['🔧', 'wrench'],
      ['⛏️', 'pick'],
      ['🧱', 'brick'],
      ['🖥️', 'desktop'],
      ['💻', 'laptop'],
      ['📝', 'memo'],
      ['📌', 'pin'],
      ['⚡', 'high voltage'],
      ['🔥', 'fire'],
      ['💥', 'collision'],
      ['🚀', 'rocket'],
      ['🌙', 'crescent moon'],
      ['☁️', 'cloud'],
      ['⏳', 'hourglass'],
      ['🧠', 'brain'],
      ['👀', 'eyes'],
      ['💡', 'light bulb'],
      ['🎯', 'target'],
      ['🏆', 'trophy'],
      ['🥇', 'gold medal'],
      ['🎉', 'party popper'],
      ['🎊', 'confetti ball'],
      ['🤖', 'robot'],
      ['✅', 'check mark'],
      ['❌', 'cross mark'],
      ['⚠️', 'warning']
    ]
  }
]

/**
 * Put `emoji` where the caret is, replacing anything selected. The message is capped at `limit`
 * UTF-16 units like the composer always caps it; the overflow is cut from the end of the draft so
 * the emoji being inserted always survives.
 */
export function insertEmoji (text: string, emoji: string, start: number, end: number, limit: number): { text: string, caret: number } {
  const from = Math.min(Math.max(start, 0), text.length)
  const to = Math.min(Math.max(end, from), text.length)
  const next = text.slice(0, from) + emoji + text.slice(to)
  const caret = from + emoji.length

  if (next.length <= limit) return { text: next, caret }

  const trimmed = next.slice(0, limit)
  return { text: trimmed, caret: Math.min(caret, trimmed.length) }
}
