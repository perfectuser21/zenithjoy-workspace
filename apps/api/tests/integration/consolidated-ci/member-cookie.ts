import express from 'express';
import request from 'supertest';
import { issueStaffSession } from '../../../src/staff-session';

export async function memberCookie(id: string) {
  const issuer = express();
  issuer.get('/', async (_req, res, next) => {
    try {
      await issueStaffSession(res, { openId: id, name: id, email: '' });
      res.sendStatus(204);
    } catch (error) { next(error); }
  });
  const issued = await request(issuer).get('/').expect(204);
  return issued.headers['set-cookie'][0].split(';')[0];
}
