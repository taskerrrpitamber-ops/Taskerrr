import type { ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';

export const colors = {
  ink: '#14213D',
  muted: '#5B6475',
  accent: '#0F766E',
  danger: '#B42318',
  line: '#D5DAE1',
};

export function Screen({ children }: { children: ReactNode }) {
  return <View style={styles.screen}>{children}</View>;
}

export function Title({ children }: { children: ReactNode }) {
  return <Text style={styles.title}>{children}</Text>;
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
        <ActivityIndicator color={plain ? colors.accent : '#fff'} />
      ) : (
        <Text style={[styles.buttonText, plain && { color: colors.accent }]}>{props.title}</Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 24, paddingTop: 64, gap: 16, backgroundColor: '#fff' },
  title: { fontSize: 26, fontWeight: '700', color: colors.ink },
  hint: { fontSize: 15, color: colors.muted },
  error: { fontSize: 14, color: colors.danger },
  field: { gap: 6 },
  label: { fontSize: 14, fontWeight: '600', color: colors.ink },
  input: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 10,
    padding: 14,
    fontSize: 17,
    color: colors.ink,
  },
  button: {
    backgroundColor: colors.accent,
    borderRadius: 10,
    paddingVertical: 15,
    alignItems: 'center',
  },
  buttonPlain: { backgroundColor: 'transparent' },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '600' },
});
