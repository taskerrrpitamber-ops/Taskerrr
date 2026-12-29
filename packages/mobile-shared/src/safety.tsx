import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Alert, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { currentLngLat } from './location.ts';
import { errorMessage, useSession } from './session.tsx';
import { Button, colors, ErrorText, Field, Hint, Screen, Title } from './ui.tsx';

/** Q23. Up to 3 contacts; they get a text with a tracking link when you press SOS. */
export function EmergencyContactsScreen() {
  const { authed, user } = useSession();
  const queryClient = useQueryClient();
  const key = ['emergency-contacts', user?.id];
  const contacts = useQuery({
    queryKey: key,
    queryFn: () => authed((api) => api.emergencyContacts()),
    retry: 2,
  });
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });
  const add = useMutation({
    mutationFn: () => authed((api) => api.addEmergencyContact({ name: name.trim(), phone })),
    onSuccess: () => {
      setName('');
      setPhone('');
      setError(null);
      void refresh();
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => authed((api) => api.deleteEmergencyContact(id)),
    onSuccess: () => void refresh(),
  });

  return (
    <Screen>
      <Title>Emergency contacts</Title>
      <Hint>
        If you press SOS during a ride, these people get a text with a link to follow your ride.
      </Hint>
      <FlatList
        data={contacts.data?.items ?? []}
        keyExtractor={(c) => c.id}
        ListEmptyComponent={contacts.isSuccess ? <Hint>No contacts yet.</Hint> : undefined}
        renderItem={({ item }) => (
          <View style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>{item.name}</Text>
              <Text style={styles.sub}>{item.phone}</Text>
            </View>
            <Button title="Remove" kind="plain" onPress={() => remove.mutate(item.id)} />
          </View>
        )}
      />
      {(contacts.data?.items.length ?? 0) < 3 ? (
        <>
          <Field label="Name" value={name} onChangeText={setName} maxLength={60} />
          <Field
            label="Mobile number"
            keyboardType="phone-pad"
            value={phone}
            onChangeText={setPhone}
            maxLength={14}
          />
          <ErrorText message={error} />
          <Button
            title="Add contact"
            busy={add.isPending}
            onPress={() =>
              name.trim() && phone ? add.mutate() : setError('Enter a name and a number')
            }
          />
        </>
      ) : (
        <Hint>You have added the maximum of 3 contacts.</Hint>
      )}
    </Screen>
  );
}

/**
 * Big red SOS. Asks to confirm, then alerts Taskerrr and your emergency contacts. Pressing again is safe: the
 * server keeps one open alert per person and doesn't send a second round of texts.
 */
export function SosButton({ rideId }: { rideId: string }) {
  const { authed } = useSession();
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  async function raise() {
    setBusy(true);
    try {
      const here = await currentLngLat().catch(() => null); // location helps, but SOS must never wait on it
      await authed((api) => api.raiseSos(rideId, here ?? {}));
      setSent(true);
      Alert.alert(
        'Help is on the way',
        'Taskerrr support and your emergency contacts have been alerted. If you are in danger, call 112.',
      );
    } catch (e) {
      Alert.alert('Could not send SOS', `${errorMessage(e)} If you are in danger, call 112.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="SOS emergency"
      disabled={busy}
      onPress={() =>
        Alert.alert('Send SOS?', 'This alerts Taskerrr support and your emergency contacts.', [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Send SOS', style: 'destructive', onPress: () => void raise() },
        ])
      }
      style={({ pressed }) => [styles.sos, pressed && { opacity: 0.8 }]}
    >
      <Text style={styles.sosText}>{sent ? 'SOS sent' : busy ? 'Sending…' : 'SOS'}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderColor: colors.line,
  },
  name: { fontSize: 16, fontWeight: '600', color: colors.ink },
  sub: { fontSize: 14, color: colors.muted },
  sos: {
    backgroundColor: colors.danger,
    borderRadius: 30,
    paddingVertical: 12,
    paddingHorizontal: 22,
    alignSelf: 'flex-start',
  },
  sosText: { color: colors.onDanger, fontWeight: '800', fontSize: 16, letterSpacing: 1 },
});
