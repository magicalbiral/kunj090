
var pg = require("./General/Model");
var nodemailer = require("nodemailer");

// Create transporter
const transporter = nodemailer.createTransport({
  host: process.env.EMAIL_HOST,
  port: process.env.EMAIL_PORT,
  secure: process.env.EMAIL_SECURE === 'true', // true for 465, false for other ports
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASSWORD,
  },
});

//  const transporter = nodemailer.createTransport({
//             host: "smtp.hostinger.com",
//             port: 465,
//             secure: true,
//             auth: {
//                 user: "support@kunj090.bet",
//                 pass: "Nodejs@2020#",
//             },
//         });

const sendWelcomeEmail = async (uid) => {
  try {
    console.log(uid)
    const result = await pg.query("SELECT * FROM users WHERE id = $1", [uid]);
    const user = result.rows[0];
    if (!user) {
      return res.status(404).send({ message: "User not found" });
    }



    const mailOptions = {
      from: process.env.EMAIL_FROM || process.env.EMAIL_USER || "support@kunj090.bet",
      to: user.email,
      subject: "Welcome to kunj090",
      html: `
           <!DOCTYPE html>
            <html>
            <head>
            <meta charset="UTF-8">
            <title>Welcome to kunj090</title>
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            </head>
            <body style="margin:0;padding:0;background-color:#f4f6f8;font-family:Arial,Helvetica,sans-serif;">
            <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                <td align="center" style="padding:40px 10px;">
                    <table width="100%" max-width="600" cellpadding="0" cellspacing="0" style="background:#0b141c;border:1px solid #22d3ee;border-radius:6px;overflow:hidden;">
                    
                    <!-- Header -->
                    <tr>
                        <td style="background:linear-gradient(135deg,#070d12 0%,#101d27 100%);border-bottom:2px solid #22d3ee;padding:24px;text-align:center;">
                        <h1 style="color:#22d3ee;margin:0;letter-spacing:1px;">Welcome to kunj090</h1>
                        </td>
                    </tr>

                    <!-- Content -->
                    <tr>
                        <td style="padding:32px;color:#e2e8f0;background:#101d27;">
                        <h2 style="margin-top:0;color:#ffffff;">We’re glad you’re here!</h2>
                        <p style="font-size:15px;line-height:1.6;color:#cbd5e1;">
                            Your account has been successfully created.  
                            You can now explore everything kunj090 has to offer.
                        </p>

                        <!-- Button -->
                        <div style="text-align:center;margin:30px 0;">
                            <a href="${process.env.FRONTEND_URL || "https://kunj090.up.railway.app"}/login" 
                            style="background:linear-gradient(135deg,#ff5a1f 0%,#ea580c 100%);color:#ffffff;text-decoration:none;
                                    padding:14px 28px;border-radius:2px;
                                    display:inline-block;font-weight:bold;letter-spacing:1px;">
                            Go to Dashboard
                            </a>
                        </div>

                        <p style="font-size:14px;color:#94a3b8;">
                            Need help? Just reply to this email — we’re always happy to help.
                        </p>
                        </td>
                    </tr>

                    <!-- Footer -->
                    <tr>
                        <td style="background:#070d12;padding:20px;text-align:center;font-size:12px;color:#94a3b8;">
                        © 2026 kunj090 · All rights reserved
                        </td>
                    </tr>

                    </table>
                </td>
                </tr>
            </table>
            </body>
            </html>

          `,
    };

    try {
      await transporter.sendMail(mailOptions);
      console.log("Welcome SMS sent successfully");
      return true;
    } catch (error) {
      console.error("Error sending Welcome SMS:", error);
      return false;
    }

  } catch (e) {
    console.log(e);
    res.status(500).send({ message: "Error sending OTP" });
  }
}

const sendResetEmail = async (to, resetLink) => {
  const mailOptions = {
    from: `"kunj090 Support" <${process.env.EMAIL_FROM || process.env.EMAIL_USER}>`,
    to: to,
    subject: 'Password Reset Request',
    html: `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <title>Password Reset</title>
        <style>
          body {
            font-family: Arial, sans-serif;
            line-height: 1.6;
            color: #333;
            max-width: 600px;
            margin: 0 auto;
            padding: 20px;
          }
          .header {
            background: linear-gradient(135deg, #070d12 0%, #101d27 100%);
            border-bottom: 2px solid #22d3ee;
            color: #22d3ee;
            padding: 20px;
            text-align: center;
            border-radius: 6px 6px 0 0;
          }
          .content {
            background: #0b141c;
            color: #e2e8f0;
            padding: 30px;
            border-radius: 0 0 6px 6px;
            border: 1px solid #162936;
            border-top: none;
          }
          .button {
            display: inline-block;
            padding: 12px 30px;
            background: linear-gradient(135deg, #ff5a1f 0%, #ea580c 100%);
            color: white;
            text-decoration: none;
            border-radius: 2px;
            margin: 20px 0;
            font-weight: bold;
          }
          .button:hover {
            opacity: 0.9;
          }
          .footer {
            text-align: center;
            margin-top: 20px;
            font-size: 12px;
            color: #666;
          }
          .warning {
            color: #e74c3c;
            font-size: 14px;
            margin-top: 20px;
            padding: 10px;
            background: #fde8e8;
            border-radius: 5px;
          }
        </style>
      </head>
      <body>
        <div class="header">
          <h1>Password Reset Request</h1>
        </div>
        <div class="content">
          <p>Hello,</p>
          <p>We received a request to reset your password. Click the button below to create a new password:</p>
          
          <div style="text-align: center;">
            <a href="${resetLink}" class="button">Reset Password</a>
          </div>
          
          <p>Or copy and paste this link into your browser:</p>
          <p style="word-break: break-all; background: #eee; padding: 10px; border-radius: 5px;">
            <a href="${resetLink}">${resetLink}</a>
          </p>
          
          <div class="warning">
            <strong>⚠️ This link will expire in 1 hour</strong><br>
            If you didn't request a password reset, please ignore this email or contact support.
          </div>
          
          <p>Best regards,<br>The kunj090 Team</p>
        </div>
        <div class="footer">
          <p>© ${new Date().getFullYear()} kunj090. All rights reserved.</p>
        </div>
      </body>
      </html>
    `,
  };

  try {
    const info = await transporter.sendMail(mailOptions);
    console.log('Reset email sent:', info.messageId);
    return { success: true, messageId: info.messageId };
  } catch (error) {
    console.error('Error sending reset email:', error);
    throw error;
  }
};


const sendOtpEmail = async (toEmail, otp, purpose = "register") => {
  const isReset = purpose === "forgot_password" || purpose === "admin_forgot_password";
  const subject = isReset
    ? "kunj090 - Password Reset OTP"
    : "kunj090 - Email Verification OTP";
  const heading = isReset ? "Password Reset Verification" : "Email Verification";
  const subtext = isReset
    ? "Use the OTP below to reset your password:"
    : "Use the OTP below to complete your registration:";

  const mailOptions = {
    from: process.env.EMAIL_FROM || process.env.EMAIL_USER || "support@kunj090.bet",
    to: toEmail,
    subject,
    html: `
      <div style="font-family: 'Space Grotesk', Arial, sans-serif; max-width: 520px; margin: 0 auto; background: #070d12; color: #ffffff; border: 1px solid #22d3ee; border-radius: 4px; padding: 28px; text-align: center;">
        <h2 style="margin: 0 0 10px; color: #22d3ee;">${heading}</h2>
        <p style="margin: 0 0 20px; font-size: 14px; color: #cbd5e1;">${subtext}</p>
        <div style="display: inline-block; background: #101d27; border: 1px solid #ff5a1f; border-radius: 4px; padding: 14px 28px; font-size: 32px; font-weight: bold; letter-spacing: 6px; color: #ffffff;">
          ${otp}
        </div>
        <p style="margin: 20px 0 0; font-size: 12px; color: #94a3b8;">
          This OTP expires in 10 minutes. If you did not request this, please ignore this email.
        </p>
      </div>
    `,
  };

  const info = await transporter.sendMail(mailOptions);
  console.log(`OTP email (${purpose}) sent to ${toEmail}:`, info.messageId);
  return { success: true, messageId: info.messageId };
};

module.exports = {
  sendWelcomeEmail,
  sendResetEmail,
  sendOtpEmail
}

