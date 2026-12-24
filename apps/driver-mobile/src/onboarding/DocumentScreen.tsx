import {
  Button,
  ErrorText,
  errorMessage,
  Field,
  Hint,
  Screen,
  Title,
  useSession,
} from '@taskerrr/mobile-shared';
import { DOCUMENT_TYPES, type DocumentType } from '@taskerrr/shared-types';
import { useQueryClient } from '@tanstack/react-query';
import * as ImagePicker from 'expo-image-picker';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Image } from 'react-native';
import { DRIVER_ME_KEY } from './DriverHomeScreen.tsx';
import { DOCUMENT_LABELS, needsExpiry, uploadDocument } from './documents.ts';

const PICKER_OPTIONS: ImagePicker.ImagePickerOptions = { mediaTypes: 'images', quality: 0.6 };

export function DocumentScreen() {
  const params = useLocalSearchParams<{ type: string; vehicleId?: string }>();
  const type = (DOCUMENT_TYPES as readonly string[]).includes(params.type)
    ? (params.type as DocumentType)
    : null;
  const { authed } = useSession();
  const queryClient = useQueryClient();
  const [asset, setAsset] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [expiryDate, setExpiryDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!type)
    return (
      <Screen>
        <ErrorText message="Unknown document" />
      </Screen>
    );
  const docType = type;

  async function pick(source: 'camera' | 'library') {
    setError(null);
    const permission =
      source === 'camera'
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) return setError('Please allow access in Settings to add the photo.');
    const result =
      source === 'camera'
        ? await ImagePicker.launchCameraAsync(PICKER_OPTIONS)
        : await ImagePicker.launchImageLibraryAsync(PICKER_OPTIONS);
    if (!result.canceled && result.assets[0]) setAsset(result.assets[0]);
  }

  async function upload() {
    if (!asset) return;
    if (needsExpiry(docType) && !/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) {
      return setError('Enter the expiry date as YYYY-MM-DD');
    }
    setBusy(true);
    setError(null);
    try {
      const profile = await uploadDocument(authed, {
        documentType: docType,
        ...(params.vehicleId ? { vehicleId: params.vehicleId } : {}),
        asset,
        ...(needsExpiry(docType) ? { expiryDate } : {}),
      });
      queryClient.setQueryData(DRIVER_ME_KEY, profile);
      router.back();
    } catch (e) {
      setError(e instanceof Error && !('status' in e) ? e.message : errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Title>{DOCUMENT_LABELS[docType]}</Title>
      <Hint>
        {docType === 'PROFILE_PHOTO'
          ? 'Take a clear photo of your face, without sunglasses or a helmet.'
          : 'Take a clear photo of the whole document. All text must be readable.'}
      </Hint>
      {asset ? (
        <Image
          source={{ uri: asset.uri }}
          style={{ width: '100%', height: 220, borderRadius: 10 }}
          resizeMode="contain"
        />
      ) : null}
      <Button
        title={asset ? 'Retake photo' : 'Take photo'}
        kind={asset ? 'plain' : 'primary'}
        onPress={() => void pick('camera')}
      />
      <Button title="Choose from gallery" kind="plain" onPress={() => void pick('library')} />
      {needsExpiry(docType) ? (
        <Field
          label="Expiry date (YYYY-MM-DD)"
          placeholder="2030-12-31"
          keyboardType="numbers-and-punctuation"
          maxLength={10}
          value={expiryDate}
          onChangeText={setExpiryDate}
        />
      ) : null}
      <ErrorText message={error} />
      {asset ? <Button title="Upload" busy={busy} onPress={() => void upload()} /> : null}
    </Screen>
  );
}
