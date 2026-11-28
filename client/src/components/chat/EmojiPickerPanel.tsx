// Emoji picker, split out so the (large) emoji-picker-react library is only
// downloaded the first time someone opens the picker. Loaded via React.lazy
// from MessageInput.
import EmojiPickerReact, { Theme, Categories, EmojiStyle } from 'emoji-picker-react';

export default function EmojiPickerPanel({ onEmojiClick }: { onEmojiClick: (emojiData: { emoji: string }) => void }) {
  return (
    <EmojiPickerReact
      onEmojiClick={onEmojiClick}
      theme={Theme.LIGHT}
      emojiStyle={EmojiStyle.NATIVE}
      width={380}
      height={450}
      searchPlaceholder="Find an emoji"
      lazyLoadEmojis
      skinTonesDisabled
      previewConfig={{ showPreview: false }}
      autoFocusSearch={false}
      suggestedEmojisMode={'recent' as any}
      categories={[
        { name: 'Recent', category: Categories.SUGGESTED },
        { name: 'Smileys & People', category: Categories.SMILEYS_PEOPLE },
        { name: 'Animals & Nature', category: Categories.ANIMALS_NATURE },
        { name: 'Food & Drink', category: Categories.FOOD_DRINK },
        { name: 'Travel & Places', category: Categories.TRAVEL_PLACES },
        { name: 'Activities', category: Categories.ACTIVITIES },
        { name: 'Objects', category: Categories.OBJECTS },
        { name: 'Symbols', category: Categories.SYMBOLS },
        { name: 'Flags', category: Categories.FLAGS },
      ]}
    />
  );
}
