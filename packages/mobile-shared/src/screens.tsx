import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Redirect, router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, View } from 'react-native';
import { errorMessage, useSession } from './session.tsx';
import { Button, colors, ErrorText, Field, Hint, Screen, Title } from './ui.tsx';

/** Entry route: sends the user wherever their session says they belong. */
export function GateScreen() {
  const { status, user } = useSession();
  if (status === 'loading') {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator />
      </View>
    );
  }
  if (status === 'signedOut') return <Redirect href="/login" />;
  if (user?.profileIncomplete) return <Redirect href="/profile" />;
  return <Redirect href="/home" />;
}

export function LoginScreen({ appName }: { appName: string }) {
  const session = useSession();
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Title>{appName}</Title>
      {!codeSent ? (
        <>
          <Hint>Enter your mobile number. We'll send you a 6-digit code.</Hint>
          <Field
            label="Mobile number"
            keyboardType="phone-pad"
            autoComplete="tel"
            maxLength={14}
            placeholder="98765 43210"
            value={phone}
            onChangeText={setPhone}
          />
          <ErrorText message={error} />
          <Button
            title="Send code"
            busy={busy}
            onPress={() =>
              run(async () => {
                await session.requestOtp(phone);
                setCodeSent(true);
              })
            }
          />
        </>
      ) : (
        <>
          <Hint>Enter the 6-digit code sent to {phone}.</Hint>
          <Field
            label="Code"
            keyboardType="number-pad"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChangeText={setCode}
          />
          <ErrorText message={error} />
          <Button
            title="Log in"
            busy={busy}
            onPress={() =>
              run(async () => {
                await session.verifyOtp(phone, code);
                router.replace('/');
              })
            }
          />
          <Button
            title="Use a different number"
            kind="plain"
            onPress={() => {
              setCodeSent(false);
              setCode('');
              setError(null);
            }}
          />
        </>
      )}
    </Screen>
  );
}

export function ProfileScreen() {
  const session = useSession();
  const [fullName, setFullName] = useState(session.user?.fullName ?? '');
  const [email, setEmail] = useState(session.user?.email ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await session.updateProfile({
        fullName: fullName.trim(),
        email: email.trim() === '' ? null : email.trim(),
      });
      router.replace('/');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Title>Your profile</Title>
      <Hint>Drivers and helpers will see your first name.</Hint>
      <Field label="Full name" autoComplete="name" value={fullName} onChangeText={setFullName} />
      <Field
        label="Email (optional)"
        keyboardType="email-address"
        autoCapitalize="none"
        autoComplete="email"
        value={email}
        onChangeText={setEmail}
      />
      <ErrorText message={error} />
      <Button title="Save" busy={busy} onPress={save} />
    </Screen>
  );
}

export function HomeScreen({ subtitle }: { subtitle: string }) {
  const { user, logout } = useSession();
  return (
    <Screen>
      <Title>Hi {user?.fullName?.split(' ')[0] ?? 'there'}</Title>
      <Hint>{subtitle}</Hint>
      <Button title="Saved places" kind="plain" onPress={() => router.push('/saved-places')} />
      <Button title="Edit profile" kind="plain" onPress={() => router.push('/profile')} />
      <Button
        title="Log out"
        kind="plain"
        onPress={() => void logout().then(() => router.replace('/login'))}
      />
    </Screen>
  );
}

export function SavedPlacesScreen() {
  const { authed, user } = useSession();
  const queryClient = useQueryClient();
  const key = ['saved-locations', user?.id];
  const places = useQuery({
    queryKey: key,
    queryFn: () => authed((api) => api.savedLocations()),
    retry: 2,
  });
  const remove = useMutation({
    mutationFn: (id: string) => authed((api) => api.deleteSavedLocation(id)),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });

  return (
    <Screen>
      <Title>Saved places</Title>
      <Hint>Adding places by map arrives with maps in Phase 3.</Hint>
      {places.isPending ? <ActivityIndicator /> : null}
      <ErrorText
        message={
          places.error
            ? errorMessage(places.error)
            : remove.error
              ? errorMessage(remove.error)
              : null
        }
      />
      <FlatList
        data={places.data?.items ?? []}
        keyExtractor={(p) => p.id}
        ListEmptyComponent={places.isSuccess ? <Hint>No saved places yet.</Hint> : undefined}
        renderItem={({ item }) => (
          <View style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={styles.rowTitle}>{item.label}</Text>
              <Text style={styles.rowSub}>{item.address}</Text>
            </View>
            <Button
              title="Delete"
              kind="plain"
              busy={remove.isPending && remove.variables === item.id}
              onPress={() => remove.mutate(item.id)}
            />
          </View>
        )}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderColor: colors.line,
  },
  rowTitle: { fontSize: 16, fontWeight: '600', color: colors.ink },
  rowSub: { fontSize: 14, color: colors.muted },
});
