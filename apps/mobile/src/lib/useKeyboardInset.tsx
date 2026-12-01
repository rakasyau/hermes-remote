import { useEffect, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import { Keyboard, Platform, View, type KeyboardEvent, type StyleProp, type ViewStyle } from 'react-native';

export type KeyboardInsetState = {
  keyboardHeight: number;
  keyboardVisible: boolean;
};

type ViewInstance = ComponentRef<typeof View>;
type MeasurableNode = ViewInstance & {
  measureInWindow?: (cb: (x: number, y: number, width: number, height: number) => void) => void;
};

/**
 * Tracks software keyboard overlap against the bottom of `containerRef` (or falls
 * back to `endCoordinates.height`) so bottom composers and modals lift reliably
 * even under Android Edge-to-Edge where `adjustResize` leaves insets unpadded.
 */
export function useKeyboardInset(containerRef?: RefObject<ViewInstance | null>): KeyboardInsetState {
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const seqRef = useRef(0);

  useEffect(() => {
    if (Platform.OS === 'web') return;

    const onShow = (event: KeyboardEvent) => {
      const seq = ++seqRef.current;
      const rawH = Math.max(0, Math.round(event.endCoordinates?.height ?? 0));
      const kbTop = event.endCoordinates?.screenY ?? 0;
      const node = containerRef?.current as MeasurableNode | null | undefined;

      if (node && typeof node.measureInWindow === 'function' && kbTop > 0) {
        node.measureInWindow((_x: number, y: number, _width: number, height: number) => {
          if (seq !== seqRef.current) return;
          if (height > 0) {
            const overlap = Math.max(0, Math.round(y + height - kbTop));
            setKeyboardHeight(rawH > 0 ? Math.min(rawH + 48, overlap) : overlap);
          } else {
            setKeyboardHeight(rawH);
          }
        });
        return;
      }

      setKeyboardHeight(rawH);
    };

    const onHide = () => {
      seqRef.current += 1;
      setKeyboardHeight(0);
    };

    const subs = Platform.OS === 'ios'
      ? [
          Keyboard.addListener('keyboardWillShow', onShow),
          Keyboard.addListener('keyboardWillHide', onHide),
          Keyboard.addListener('keyboardDidShow', onShow),
          Keyboard.addListener('keyboardDidHide', onHide),
        ]
      : [
          Keyboard.addListener('keyboardDidShow', onShow),
          Keyboard.addListener('keyboardDidHide', onHide),
        ];

    return () => {
      for (const sub of subs) sub.remove();
    };
  }, [containerRef]);

  return {
    keyboardHeight,
    keyboardVisible: keyboardHeight > 0,
  };
}

export function KeyboardShiftView({
  children,
  style,
  enabled = true,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  enabled?: boolean;
}) {
  const outerRef = useRef<ViewInstance | null>(null);
  const { keyboardHeight } = useKeyboardInset(outerRef);
  const bottomPad = enabled ? keyboardHeight : 0;

  return (
    <View ref={outerRef} style={[{ flex: 1 }, style]}>
      <View style={{ flex: 1, paddingBottom: bottomPad }}>
        {children}
      </View>
    </View>
  );
}
