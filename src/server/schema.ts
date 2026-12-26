export const SCHEMA = `
create table if not exists skenario (
  id          text primary key,
  kunci_hash  bytea not null,
  asal        text references skenario(id) on delete set null,
  urut        integer not null default 0,
  dibuat      timestamptz not null default now(),
  check (urut >= 0)
);
create table if not exists operasi (
  skenario    text not null references skenario(id) on delete cascade,
  urut        integer not null check (urut > 0),
  id          uuid not null,
  isi         jsonb not null,
  dibuat      timestamptz not null default now(),
  primary key (skenario, urut),
  unique (skenario, id)
);
create table if not exists kuota (
  ember       text not null,
  jendela     bigint not null,
  jumlah      integer not null,
  primary key (ember, jendela)
);
`;
