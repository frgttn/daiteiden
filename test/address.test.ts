import { test } from 'node:test';
import assert from 'node:assert/strict';

import { formatAddress, matchHouse, searchNames } from '../src/address.ts';

const STREETS = [
  'просп. Науки', 'вул. Науки', 'просп. Поля Олександра', 'просп. Олександра Поля', 'вул. Поля',
  'ріг пр. Олександра Поля/пр. Пушкіна', 'просп. Яворницького Дмитра', 'вул. Робоча', 'вул. Робоча Слобідка',
  'вул. Січеславська Набережна', "вул. Лук'янівська",
];

test('a street is found by its main word, without its kind, in any word order', () => {
  assert.deepEqual(searchNames(STREETS, 'науки'), ['вул. Науки', 'просп. Науки']);
  assert.deepEqual(searchNames(STREETS, 'просп. Яворницького'), ['просп. Яворницького Дмитра']);
  assert.deepEqual(searchNames(STREETS, 'Яворн'), ['просп. Яворницького Дмитра']);
});

test('names that match more closely come first, street corners last', () => {
  assert.deepEqual(searchNames(STREETS, 'Робоча'), ['вул. Робоча', 'вул. Робоча Слобідка']);
  assert.deepEqual(searchNames(STREETS, 'Олександра Поля'), ['просп. Олександра Поля', 'просп. Поля Олександра', 'ріг пр. Олександра Поля/пр. Пушкіна']);
});

test('Russian spelling, Latin look-alikes and apostrophes still match', () => {
  assert.deepEqual(searchNames(STREETS, 'Сичеслав'), ['вул. Січеславська Набережна']);
  assert.deepEqual(searchNames(STREETS, 'Лукянів'), ["вул. Лук'янівська"]);
  assert.deepEqual(searchNames(STREETS, 'Hayки'), ['вул. Науки', 'просп. Науки']);
});

test('nothing for an empty query or one that matches nothing', () => {
  assert.deepEqual(searchNames(STREETS, 'вул.'), []);
  assert.deepEqual(searchNames(STREETS, 'Хрещатик'), []);
});

const HOUSES = ['1', '3', '5', '12', '12А', '12/1', '12к2', '120', '14-Б'];

test('a house number matches exactly, ignoring case, spaces, dashes and Latin letters', () => {
  assert.deepEqual(matchHouse(HOUSES, '5'), { exact: '5', candidates: [] });
  assert.deepEqual(matchHouse(HOUSES, '12a'), { exact: '12А', candidates: [] });
  assert.deepEqual(matchHouse(HOUSES, '14 б'), { exact: '14-Б', candidates: [] });
  assert.deepEqual(matchHouse(HOUSES, '12 корп. 2'), { exact: '12к2', candidates: [] });
});

test('otherwise houses with the same number are offered, but not longer numbers', () => {
  assert.deepEqual(matchHouse(HOUSES, '14'), { candidates: ['14-Б'] });
  assert.deepEqual(matchHouse(HOUSES.filter((h) => h !== '12'), '12'), { candidates: ['12/1', '12А', '12к2'] });
  assert.deepEqual(matchHouse(HOUSES, '7'), { candidates: [] });
});

test('an address reads without the default city and without "-" for a whole street', () => {
  assert.equal(formatAddress({ city: 'м. Дніпро', street: 'просп. Науки', house: '5' }), 'просп. Науки, 5');
  assert.equal(formatAddress({ city: 'с. Дачне', street: 'вул. Садова', house: '-' }), 'с. Дачне, вул. Садова');
  assert.equal(formatAddress({ city: 'с. Філія', street: '', house: '3' }), 'с. Філія, 3');
});
