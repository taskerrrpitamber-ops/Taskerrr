import type { ReactNode } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';

/**
 * Premium palette (Q83 answer, Q85 default): deep navy and gold on warm ivory. Every screen takes its colours from
 * here, so the brand can be tuned in one place. Text pairs keep at least 4.5:1 contrast for daylight use.
 */
export const colors = {
  /** Body text: deep navy. */
  ink: '#0B1B33',
  muted: '#5E6472',
  /** Primary actions and selected chips: royal navy. */
  accent: '#0B1F3A',
  /** Text and spinners on `accent`: champagne. */
  onAccent: '#F3E6C4',
  /** Decorative gold: stars, rules, emblems. Not for small text. */
  gold: '#9C7A33',
  /** Gold dark enough for text on ivory (plain buttons, links). */
  goldText: '#7A5C1E',
  /** Screen background: warm ivory. */
  bg: '#FBF8F2',
  surface: '#FFFFFF',
  /** Cards and panels. */
  surfaceAlt: '#F3EEE3',
  line: '#E2D9C6',
  danger: '#9B1C1C',
  dangerBg: '#FBEAEA',
  onDanger: '#FFFFFF',
  success: '#1E5B3A',
  successBg: '#EAF3EC',
  noticeBg: '#FBF3DF',
  /** Chat: my messages. */
  mineBubble: '#E9EDF5',
};

/** Serif headings without bundling a font (no new dependency): Georgia on iOS, the system serif on Android. */
export const fonts = {
  display: Platform.select({ ios: 'Georgia', android: 'serif', default: 'serif' }),
};

export function Screen({ children }: { children: ReactNode }) {
  return <View style={styles.screen}>{children}</View>;
}

export function Title({ children }: { children: ReactNode }) {
  return <Text style={styles.title}>{children}</Text>;
}

/** The brand mark on the sign-in screen: spaced serif capitals over a thin gold rule. */
export function Wordmark({ name, tagline }: { name: string; tagline?: string }) {
  return (
    <View style={styles.wordmark}>
      <Text style={styles.wordmarkText} accessibilityRole="header">
        {name.toUpperCase()}
      </Text>
      <View style={styles.rule} />
      {tagline ? <Text style={styles.tagline}>{tagline}</Text> : null}
    </View>
  );
}

export function Hint({ children }: { children: ReactNode }) {
  return <Text style={styles.hint}>{children}</Text>;
}

export function ErrorText({ message }: { message: string | null }) {
  return message ? <Text style={styles.error}>{message}</Text> : null;
}

export function Field(props: TextInputProps & { label: string }) {
  const { label, ...input } = props;
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput placeholderTextColor={colors.muted} style={styles.input} {...input} />
    </View>
  );
}

export function Button(props: {
  title: string;
  onPress: () => void;
  busy?: boolean;
  kind?: 'primary' | 'plain';
}) {
  const plain = props.kind === 'plain';
  return (
    <Pressable
      accessibilityRole="button"
      disabled={props.busy}
      onPress={props.onPress}
      style={({ pressed }) => [
        styles.button,
        plain && styles.buttonPlain,
        pressed && { opacity: 0.8 },
      ]}
    >
      {props.busy ? (
        <ActivityIndicator color={plain ? colors.goldText : colors.onAccent} />
      ) : (
        <Text style={[styles.buttonText, plain && { color: colors.goldText }]}>{props.title}</Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 24, paddingTop: 64, gap: 16, backgroundColor: colors.bg },
  title: {
    fontSize: 28,
    fontWeight: '600',
    color: colors.ink,
    fontFamily: fonts.display,
    letterSpacing: 0.3,
  },
  hint: { fontSize: 15, color: colors.muted },
  wordmark: { alignItems: 'center', gap: 10, marginTop: 24, marginBottom: 16 },
  wordmarkText: {
    fontFamily: fonts.display,
    fontSize: 30,
    letterSpacing: 6,
    // Letter spacing also follows the last letter; matching padding keeps the mark centred.
    paddingLeft: 6,
    color: colors.accent,
  },
  rule: { width: 56, height: 2, backgroundColor: colors.gold },
  tagline: { fontSize: 15, color: colors.muted, fontStyle: 'italic', textAlign: 'center' },
  error: { fontSize: 14, color: colors.danger },
  field: { gap: 6 },
  label: { fontSize: 14, fontWeight: '600', color: colors.ink },
  input: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 12,
    padding: 14,
    fontSize: 17,
    color: colors.ink,
    backgroundColor: colors.surface,
  },
  button: {
    backgroundColor: colors.accent,
    borderRadius: 12,
    paddingVertical: 15,
    alignItems: 'center',
  },
  buttonPlain: { backgroundColor: 'transparent' },
  buttonText: { color: colors.onAccent, fontSize: 16, fontWeight: '600', letterSpacing: 0.4 },
});
