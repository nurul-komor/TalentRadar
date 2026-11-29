import { MongoClient } from 'mongodb'
import { readFileSync } from 'fs'
const env = Object.fromEntries(readFileSync('.env','utf8').split('\n').filter(l=>l&&!l.startsWith('#')).map(l=>{const i=l.indexOf('=');return [l.slice(0,i),l.slice(i+1).trim()]}))
const action = process.argv[2]
const c = new MongoClient(env.MONGODB_URI); await c.connect()
const col = c.db(env.MONGODB_DB_NAME).collection('profiles')
const q = { email: 'nurulkomor123@gmail.com' }
if (action === 'clear') { await col.updateOne(q, { $set: { username: null } }); }
else if (action === 'restore') { await col.updateOne(q, { $set: { username: 'nurul-komor' } }); }
const p = await col.findOne(q, {projection:{username:1}})
console.log('username now:', JSON.stringify(p.username))
await c.close()
