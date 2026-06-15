const mongoose = require('mongoose');

const agentResultSchema = new mongoose.Schema({
  name: String,
  output: String
}, { _id: false });

const debateSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  idea: { type: String, required: true },
  agents: [agentResultSchema],
  scores: {
    demand: Number,
    buildability: Number,
    monetization: Number,
    differentiation: Number,
    overall: Number
  },
  verdict: String,
  nextAction: String,
  createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('Debate', debateSchema);
