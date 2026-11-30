import {
  apiRequest,
} from "@/lib/api/client";

import type {
  CreateMigrationInput,
  MigrationBatch,
  MigrationData,
  MigrationField,
  MigrationJobData,
  MigrationListData,
  MigrationUploadData,
} from "@/features/migration/types";


export async function listMigrationBatches(
  limit = 100,
): Promise<MigrationListData> {
  const parameters =
    new URLSearchParams();

  parameters.set(
    "limit",
    String(limit),
  );

  const response =
    await apiRequest<MigrationListData>(
      `/migrations/?${parameters.toString()}`,
    );

  return response.data;
}


export async function getMigrationBatch(
  batchId: string,
): Promise<MigrationBatch> {
  const response =
    await apiRequest<MigrationData>(
      `/migrations/${batchId}/`,
    );

  return response.data.migration;
}


export async function createMigrationBatch(
  input: CreateMigrationInput,
): Promise<MigrationBatch> {
  const response =
    await apiRequest<MigrationData>(
      "/migrations/",
      {
        method: "POST",
        body: input,
      },
    );

  return response.data.migration;
}


export async function uploadMigrationFile(
  batchId: string,
  file: File,
): Promise<MigrationUploadData> {
  const formData =
    new FormData();

  formData.append(
    "file",
    file,
  );

  const response =
    await apiRequest<MigrationUploadData>(
      `/migrations/${batchId}/upload/`,
      {
        method: "POST",
        body: formData,
      },
    );

  return response.data;
}


export async function validateMigration(
  batchId: string,
): Promise<MigrationJobData> {
  const response =
    await apiRequest<MigrationJobData>(
      `/migrations/${batchId}/validate/`,
      {
        method: "POST",
      },
    );

  return response.data;
}


export async function importMigration(
  batchId: string,
): Promise<MigrationJobData> {
  const response =
    await apiRequest<MigrationJobData>(
      `/migrations/${batchId}/import/`,
      {
        method: "POST",
      },
    );

  return response.data;
}

export async function getMigrationSchema(
  batchId: string,
): Promise<{ fields: Record<string, MigrationField>; mapping: Record<string, string> }> {
  const response = await apiRequest<{ schema: { fields: Record<string, MigrationField> }; mapping: Record<string, string> }>(
    `/migrations/${batchId}/mapping/`,
  );
  return { fields: response.data.schema.fields, mapping: response.data.mapping || {} };
}


export async function saveMigrationMapping(
  batchId: string,
  mapping: Record<string, string>,
): Promise<MigrationBatch> {
  const response = await apiRequest<MigrationData>(
    `/migrations/${batchId}/mapping/`,
    { method: "PATCH", body: { mapping } },
  );
  return response.data.migration;
}


export async function importMigrationRows(
  batchId: string,
  skipInvalidRows: boolean,
): Promise<MigrationJobData> {
  const response = await apiRequest<MigrationJobData>(
    `/migrations/${batchId}/import/`,
    { method: "POST", body: { skip_invalid_rows: skipInvalidRows } },
  );
  return response.data;
}
