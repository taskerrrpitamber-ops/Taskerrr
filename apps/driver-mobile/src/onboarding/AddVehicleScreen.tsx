import {
  Button,
  colors,
  ErrorText,
  errorMessage,
  Field,
  Hint,
  Screen,
  Title,
  useSession,
} from '@taskerrr/mobile-shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { DRIVER_ME_KEY } from './DriverHomeScreen.tsx';

export function AddVehicleScreen() {
  const { authed } = useSession();
  const queryClient = useQueryClient();
  const types = useQuery({
    queryKey: ['vehicle-types'],
    queryFn: () => authed((api) => api.vehicleTypes()),
    retry: 2,
  });
  const [typeCode, setTypeCode] = useState<string | null>(null);
  const [form, setForm] = useState({
    registrationNumber: '',
    brand: '',
    model: '',
    color: '',
    manufacturingYear: '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (key: keyof typeof form) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  async function save() {
    if (!typeCode) return setError('Choose the vehicle type');
    setBusy(true);
    setError(null);
    try {
      const profile = await authed((api) =>
        api.addVehicle({
          vehicleTypeCode: typeCode,
          ...form,
          manufacturingYear: Number(form.manufacturingYear),
        }),
      );
      queryClient.setQueryData(DRIVER_ME_KEY, profile);
      router.back();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView>
      <Screen>
        <Title>Add a vehicle</Title>
        <Hint>Enter the details exactly as on the RC.</Hint>
        <View style={styles.chips}>
          {(types.data?.items ?? []).map((t) => (
            <Pressable
              key={t.code}
              onPress={() => setTypeCode(t.code)}
              style={[styles.chip, typeCode === t.code && styles.chipOn]}
            >
              <Text style={[styles.chipText, typeCode === t.code && { color: colors.onAccent }]}>
                {t.name}
              </Text>
            </Pressable>
          ))}
        </View>
        <Field
          label="Number plate"
          autoCapitalize="characters"
          placeholder="MH01AB1234"
          value={form.registrationNumber}
          onChangeText={set('registrationNumber')}
        />
        <Field label="Brand" value={form.brand} onChangeText={set('brand')} />
        <Field label="Model" value={form.model} onChangeText={set('model')} />
        <Field label="Colour" value={form.color} onChangeText={set('color')} />
        <Field
          label="Year of manufacture"
          keyboardType="number-pad"
          maxLength={4}
          value={form.manufacturingYear}
          onChangeText={set('manufacturingYear')}
        />
        <ErrorText message={error ?? (types.error ? errorMessage(types.error) : null)} />
        <Button title="Save vehicle" busy={busy} onPress={save} />
      </Screen>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  chip: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 20,
    paddingVertical: 8,
    paddingHorizontal: 16,
  },
  chipOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  chipText: { fontSize: 15, color: colors.ink },
});
